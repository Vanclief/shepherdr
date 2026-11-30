package main

// Moods: a playlist played three ways (random, loop, discover) and songs to
// suggest for it. Spotify has no recommendations any more, so a suggestion is
// a song by one of the mood's own artists that isn't in it yet.

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"sort"
	"strings"
)

func randInt(n int) int {
	if n <= 0 {
		return 0
	}
	i, _ := rand.Int(rand.Reader, big.NewInt(int64(n)))
	return int(i.Int64())
}

func shuffle[T any](s []T) {
	for i := len(s) - 1; i > 0; i-- {
		j := randInt(i + 1)
		s[i], s[j] = s[j], s[i]
	}
}

// playMode plays a playlist: random (shuffled, every song of it) or loop (in
// order), both repeating the playlist when it ends, or discover.
func playMode(args []string) (map[string]any, error) {
	if len(args) == 2 && args[1] == "discover" {
		return discover(args[:1])
	}
	if len(args) != 2 || (args[1] != "random" && args[1] != "loop") {
		return nil, errors.New("mode takes a playlist and random, loop or discover")
	}
	id := playlistID(args[0])
	random := args[1] == "random"
	start := 0
	if random {
		// Start on a random song too: shuffle only reorders what comes after.
		status, data, err := call("GET", "/playlists/"+url.PathEscape(id)+"?fields=items(total)", nil)
		if err != nil {
			return nil, err
		}
		var p struct {
			Items struct {
				Total int `json:"total"`
			} `json:"items"`
		}
		if status == 200 {
			json.Unmarshal(data, &p)
		}
		start = randInt(p.Items.Total)
	}
	err := control("PUT", "/me/player/play", map[string]any{
		"context_uri": "spotify:playlist:" + id,
		"offset":      map[string]int{"position": start},
	})
	if err != nil {
		return nil, err
	}
	err = control("PUT", fmt.Sprintf("/me/player/shuffle?state=%t", random), nil)
	if err != nil {
		return nil, err
	}
	err = control("PUT", "/me/player/repeat?state=context", nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"mode": args[1]}, nil
}

// searchTracks returns up to 10 tracks for a query.
func searchTracks(q string) ([]spotifyTrack, error) {
	status, data, err := call("GET", "/search?"+url.Values{"q": {q}, "type": {"track"}, "limit": {"10"}}.Encode(), nil)
	if err != nil {
		return nil, err
	}
	if status != 200 {
		return nil, apiError(status, data)
	}
	var r struct {
		Tracks struct {
			Items []spotifyTrack `json:"items"`
		} `json:"tracks"`
	}
	err = json.Unmarshal(data, &r)
	return r.Tracks.Items, err
}

// suggest finds up to n songs by the mood's artists that aren't in it. It
// searches a few of its most frequent artists, picked at random so each ask
// brings different ones; artists is how many (one search each).
func suggest(id string, n, artists int) ([]trackOut, error) {
	items, err := playlistItems([]string{id})
	if err != nil {
		return nil, err
	}
	have := map[string]bool{}
	counts := map[string]int{}
	for _, t := range items {
		have[t.URI] = true
		have[strings.ToLower(t.Name+"|"+t.Artists)] = true
		counts[strings.Split(t.Artists, ", ")[0]]++
	}
	if len(counts) == 0 {
		return []trackOut{}, nil
	}
	names := make([]string, 0, len(counts))
	for a := range counts {
		names = append(names, a)
	}
	sort.Slice(names, func(i, j int) bool { return counts[names[i]] > counts[names[j]] })
	if len(names) > 2*artists {
		names = names[:2*artists]
	}
	shuffle(names)
	if len(names) > artists {
		names = names[:artists]
	}
	out := []trackOut{}
	for _, a := range names {
		found, err := searchTracks(fmt.Sprintf("artist:%q", a))
		if err != nil {
			return nil, err
		}
		for _, t := range found {
			o := t.out()
			key := strings.ToLower(o.Name + "|" + o.Artists)
			if have[o.URI] || have[key] {
				continue
			}
			have[o.URI] = true
			have[key] = true
			out = append(out, o)
		}
	}
	shuffle(out)
	if len(out) > n {
		out = out[:n]
	}
	return out, nil
}

func suggestCmd(args []string) ([]trackOut, error) {
	if len(args) < 1 {
		return nil, errors.New("suggest takes a playlist")
	}
	n := 3
	if len(args) > 1 {
		fmt.Sscan(args[1], &n)
	}
	return suggest(playlistID(args[0]), n, 3)
}

// discover plays only songs that aren't in the mood: suggestions, shuffled.
func discover(args []string) (map[string]any, error) {
	if len(args) != 1 {
		return nil, errors.New("discover takes a playlist")
	}
	found, err := suggest(playlistID(args[0]), 50, 6)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		return nil, errors.New("found no songs for this mood yet: add a few first")
	}
	uris := make([]string, len(found))
	for i, t := range found {
		uris[i] = t.URI
	}
	err = control("PUT", "/me/player/play", map[string]any{"uris": uris})
	if err != nil {
		return nil, err
	}
	err = control("PUT", "/me/player/shuffle?state=false", nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"mode": "discover", "tracks": len(uris)}, nil
}
