package main

// Moods: a playlist played three ways (random, loop, discover) and songs to
// suggest for it. Spotify has no recommendations any more, so Claude (the
// claude command, when it's installed) picks songs by other artists that fit
// the mood; without it, a suggestion is a song by one of the mood's own
// artists that isn't in it yet.

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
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

// suggest finds up to n songs that fit the mood and aren't in it: Claude's
// picks, or else songs by its own artists, as many as artists (one search each).
func suggest(id string, n, artists int) ([]trackOut, error) {
	items, err := playlistItems([]string{id})
	if err != nil {
		return nil, err
	}
	if len(items) == 0 {
		return []trackOut{}, nil
	}
	have := map[string]bool{}
	for _, t := range items {
		have[t.URI] = true
		have[strings.ToLower(t.Name+"|"+t.Artists)] = true
	}
	out := agentSuggest(id, items, have, n)
	if len(out) > 0 {
		return out, nil
	}
	return artistSuggest(items, have, n, artists)
}

// agentSuggest finds Claude's picks on Spotify, skipping any it can't find.
func agentSuggest(id string, items []trackOut, have map[string]bool, n int) []trackOut {
	// Ask for a few more: some picks aren't on Spotify.
	picks := agentPicks(playlistName(id), items, n+n/2+1)
	out := []trackOut{}
	for _, p := range picks {
		if len(out) == n {
			break
		}
		found, err := searchTracks(fmt.Sprintf("track:%q artist:%q", p.title, p.artist))
		if err != nil {
			continue
		}
		for _, t := range found {
			o := t.out()
			key := strings.ToLower(o.Name + "|" + o.Artists)
			if have[o.URI] || have[key] || !strings.Contains(strings.ToLower(o.Artists), strings.ToLower(p.artist)) {
				continue
			}
			have[o.URI] = true
			have[key] = true
			out = append(out, o)
			break
		}
	}
	return out
}

type pick struct{ artist, title string }

// agentPicks asks Claude for n songs by other artists that fit the mood, or
// nil when it can't.
func agentPicks(mood string, items []trackOut, n int) []pick {
	bin := claudePath()
	if bin == "" {
		return nil
	}
	songs := make([]string, len(items))
	for i, t := range items {
		songs[i] = t.Artists + " — " + t.Name
	}
	shuffle(songs)
	if len(songs) > 150 {
		songs = songs[:150]
	}
	prompt := fmt.Sprintf("A playlist called %q has these songs:\n%s\n\n"+
		"Suggest %d other songs that fit it, by artists who aren't in it, mixing well-known and lesser-known ones. "+
		"One per line as Artist — Title, and nothing else.", mood, strings.Join(songs, "\n"), n)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "-p", "--tools", "", "--model", "sonnet", "--no-session-persistence",
		"--system-prompt", "You pick music for playlists.")
	cmd.Stdin = strings.NewReader(prompt)
	cmd.Dir = os.TempDir()
	data, err := cmd.Output()
	if err != nil {
		return nil
	}
	var picks []pick
	for _, line := range strings.Split(string(data), "\n") {
		artist, title, ok := strings.Cut(strings.Trim(line, " -*\t"), " — ")
		if !ok {
			continue
		}
		picks = append(picks, pick{strings.TrimSpace(artist), strings.TrimSpace(title)})
	}
	return picks
}

// claudePath is the claude command: on the PATH, or where its installer puts
// it, since an app started from the Dock has a short PATH.
func claudePath() string {
	bin, err := exec.LookPath("claude")
	if err == nil {
		return bin
	}
	home, _ := os.UserHomeDir()
	bin = filepath.Join(home, ".local", "bin", "claude")
	_, err = os.Stat(bin)
	if err != nil {
		return ""
	}
	return bin
}

func playlistName(id string) string {
	status, data, err := call("GET", "/playlists/"+url.PathEscape(id)+"?fields=name", nil)
	if err != nil || status != 200 {
		return ""
	}
	var p struct {
		Name string `json:"name"`
	}
	json.Unmarshal(data, &p)
	return p.Name
}

// artistSuggest picks songs by a few of the mood's most frequent artists,
// picked at random so each ask brings different ones.
func artistSuggest(items []trackOut, have map[string]bool, n, artists int) ([]trackOut, error) {
	counts := map[string]int{}
	for _, t := range items {
		counts[strings.Split(t.Artists, ", ")[0]]++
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

// discover plays only songs that aren't in the mood: suggestions.
func discover(args []string) (map[string]any, error) {
	if len(args) != 1 {
		return nil, errors.New("discover takes a playlist")
	}
	found, err := suggest(playlistID(args[0]), 30, 6)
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
