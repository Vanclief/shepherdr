package main

// Playlist folders. Spotify's Web API doesn't show them, but the Spotify app
// keeps the user's library list (the "rootlist", folders included) in a
// LevelDB on disk. Without the app, or if it changes how it keeps it,
// playlists simply have no folder.

import (
	"bytes"
	"encoding/binary"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/syndtr/goleveldb/leveldb/comparer"
	"github.com/syndtr/goleveldb/leveldb/journal"
	"github.com/syndtr/goleveldb/leveldb/opt"
	"github.com/syndtr/goleveldb/leveldb/storage"
	"github.com/syndtr/goleveldb/leveldb/table"
)

// spotifyComparer reads tables written with the app's own key order; only
// its name differs, and reading a table straight through doesn't compare.
type spotifyComparer struct{ comparer.Comparer }

func (spotifyComparer) Name() string { return "greenbase.KeyComparator" }

// rootlistRecord is the newest copy of the user's rootlist in the app's
// LevelDB: tables (.ldb) and the journal (.log) not yet written to a table.
func rootlistRecord(user string) []byte {
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, "Library", "Application Support", "Spotify", "PersistentCache", "Users", user+"-user", "primary.ldb")
	want := []byte("spotify:user:" + user + ":rootlist#")
	var best []byte
	var bestSeq uint64
	found := false
	keep := func(key []byte, seq uint64, value []byte, live bool) {
		if !bytes.HasPrefix(key, []byte("!pl#slc#")) || !bytes.HasSuffix(key, want) {
			return
		}
		if found && seq < bestSeq {
			return
		}
		found = true
		bestSeq = seq
		best = nil
		if live {
			best = bytes.Clone(value)
		}
	}

	tables, _ := filepath.Glob(filepath.Join(dir, "*.ldb"))
	for _, name := range tables {
		f, err := os.Open(name)
		if err != nil {
			continue
		}
		info, err := f.Stat()
		if err != nil {
			f.Close()
			continue
		}
		r, err := table.NewReader(f, info.Size(), storage.FileDesc{}, nil, nil, &opt.Options{Comparer: spotifyComparer{comparer.DefaultComparer}})
		if err != nil {
			f.Close()
			continue
		}
		it := r.NewIterator(nil, nil)
		for it.Next() {
			// A table key ends in 8 bytes: the sequence number and the kind.
			k := it.Key()
			if len(k) < 8 {
				continue
			}
			trailer := binary.LittleEndian.Uint64(k[len(k)-8:])
			keep(k[:len(k)-8], trailer>>8, it.Value(), trailer&0xff == 1)
		}
		it.Release()
		f.Close()
	}

	logs, _ := filepath.Glob(filepath.Join(dir, "*.log"))
	for _, name := range logs {
		f, err := os.Open(name)
		if err != nil {
			continue
		}
		jr := journal.NewReader(f, nil, false, true)
		for {
			r, err := jr.Next()
			if err != nil {
				break
			}
			batch, err := io.ReadAll(r)
			if err != nil {
				continue
			}
			readBatch(batch, keep)
		}
		f.Close()
	}
	return best
}

// readBatch walks a journal record: a sequence number, a count, then each
// write as its kind, key and (for a put) value.
func readBatch(b []byte, keep func(key []byte, seq uint64, value []byte, live bool)) {
	if len(b) < 12 {
		return
	}
	seq := binary.LittleEndian.Uint64(b)
	n := binary.LittleEndian.Uint32(b[8:])
	b = b[12:]
	field := func() ([]byte, bool) {
		l, m := binary.Uvarint(b)
		if m <= 0 || uint64(len(b)-m) < l {
			return nil, false
		}
		out := b[m : m+int(l)]
		b = b[m+int(l):]
		return out, true
	}
	for i := uint32(0); i < n && len(b) > 0; i++ {
		live := b[0] == 1
		b = b[1:]
		key, ok := field()
		if !ok {
			return
		}
		var value []byte
		if live {
			value, ok = field()
			if !ok {
				return
			}
		}
		keep(key, seq+uint64(i), value, live)
	}
}

// spotifyURIs collects, in order, the Spotify URIs in a protobuf message and
// the messages inside it.
func spotifyURIs(b []byte, out *[]string) {
	for len(b) > 0 {
		tag, n := binary.Uvarint(b)
		if n <= 0 {
			return
		}
		b = b[n:]
		switch tag & 7 {
		case 0:
			_, n = binary.Uvarint(b)
			if n <= 0 {
				return
			}
			b = b[n:]
		case 1:
			if len(b) < 8 {
				return
			}
			b = b[8:]
		case 5:
			if len(b) < 4 {
				return
			}
			b = b[4:]
		case 2:
			l, n := binary.Uvarint(b)
			if n <= 0 || uint64(len(b)-n) < l {
				return
			}
			field := b[n : n+int(l)]
			b = b[n+int(l):]
			if bytes.HasPrefix(field, []byte("spotify:")) {
				*out = append(*out, string(field))
			} else {
				spotifyURIs(field, out)
			}
		default:
			return
		}
	}
}

// libraryOrder is where each playlist sits in the user's library, and the
// folder it's in ("Rock", or "Rock / Metal" when nested), as the app shows it.
func libraryOrder(user string) (map[string]int, map[string]string) {
	var items []string
	spotifyURIs(rootlistRecord(user), &items)
	order := map[string]int{}
	folder := map[string]string{}
	var path []string
	for _, item := range items {
		switch {
		case strings.HasPrefix(item, "spotify:start-group:"):
			// spotify:start-group:<id>:<name, form-encoded>
			parts := strings.SplitN(item, ":", 4)
			name := ""
			if len(parts) == 4 {
				name = parts[3]
				unescaped, err := url.QueryUnescape(name)
				if err == nil {
					name = unescaped
				}
			}
			path = append(path, name)
		case strings.HasPrefix(item, "spotify:end-group:"):
			if len(path) > 0 {
				path = path[:len(path)-1]
			}
		default:
			_, seen := order[item]
			if seen {
				continue
			}
			order[item] = len(order)
			if len(path) > 0 {
				folder[item] = strings.Join(path, " / ")
			}
		}
	}
	return order, folder
}
