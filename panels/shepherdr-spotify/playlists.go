package main

// Search, play anything, the queue and playlists: what the panel's Playlists
// section and the shepherdr MCP tools use.

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

// maxItems caps how many tracks one command looks up or adds: each search is
// a request, and development mode apps get few.
const maxItems = 100

// asURI turns a Spotify URI or open.spotify.com link into a URI, or returns
// "" for anything else.
func asURI(s string) string {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "spotify:") {
		return s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host != "open.spotify.com" {
		return ""
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	// Links can start with a locale: /intl-es/track/<id>.
	if len(parts) == 3 && strings.HasPrefix(parts[0], "intl-") {
		parts = parts[1:]
	}
	if len(parts) != 2 {
		return ""
	}
	return "spotify:" + parts[0] + ":" + parts[1]
}

func uriKind(uri string) string {
	parts := strings.Split(uri, ":")
	if len(parts) < 3 {
		return ""
	}
	return parts[1]
}

// tracks turns items into track URIs, searching the ones that are text. It
// returns the items it found nothing for as missing.
func tracks(items []string) ([]string, []string, error) {
	if len(items) > maxItems {
		return nil, nil, fmt.Errorf("at most %d tracks at a time", maxItems)
	}
	var uris, missing []string
	for _, item := range items {
		uri := asURI(item)
		if uri == "" {
			found, err := search(item)
			if err != nil {
				return nil, nil, err
			}
			if found == "" {
				missing = append(missing, item)
				continue
			}
			uri = found
		}
		if uriKind(uri) != "track" && uriKind(uri) != "episode" {
			return nil, nil, fmt.Errorf("%s is not a track", item)
		}
		uris = append(uris, uri)
	}
	return uris, missing, nil
}

// play resumes with no items. One album, playlist or artist plays from its
// start; tracks (URIs or search text) play in order.
func play(items []string) (map[string]any, error) {
	if len(items) == 0 {
		return nil, control("PUT", "/me/player/play", nil)
	}
	if len(items) == 1 {
		uri := asURI(items[0])
		kind := uriKind(uri)
		if kind == "album" || kind == "playlist" || kind == "artist" || kind == "show" {
			return map[string]any{"playing": uri}, control("PUT", "/me/player/play", map[string]any{"context_uri": uri})
		}
	}
	uris, missing, err := tracks(items)
	if err != nil {
		return nil, err
	}
	if len(uris) == 0 {
		return nil, errors.New("found none of those tracks")
	}
	err = control("PUT", "/me/player/play", map[string]any{"uris": uris})
	if err != nil {
		return nil, err
	}
	return map[string]any{"playing": uris, "not_found": missing}, nil
}

func queue(items []string) (map[string]any, error) {
	if len(items) != 1 {
		return nil, errors.New("queue takes one track")
	}
	uris, _, err := tracks(items)
	if err != nil {
		return nil, err
	}
	if len(uris) == 0 {
		return nil, fmt.Errorf("found no track for %q", items[0])
	}
	return map[string]any{"queued": uris[0]}, control("POST", "/me/player/queue?uri="+url.QueryEscape(uris[0]), nil)
}

type trackOut struct {
	URI      string `json:"uri"`
	Name     string `json:"name"`
	Artists  string `json:"artists"`
	Album    string `json:"album,omitempty"`
	Duration int    `json:"duration,omitempty"`
}

type spotifyTrack struct {
	URI      string `json:"uri"`
	Name     string `json:"name"`
	Duration int    `json:"duration_ms"`
	Artists  []struct {
		Name string `json:"name"`
	} `json:"artists"`
	Album struct {
		Name string `json:"name"`
	} `json:"album"`
}

func (t spotifyTrack) out() trackOut {
	var names []string
	for _, a := range t.Artists {
		names = append(names, a.Name)
	}
	return trackOut{URI: t.URI, Name: t.Name, Artists: strings.Join(names, ", "), Album: t.Album.Name, Duration: t.Duration}
}

// searchAll is the search the MCP tool offers: up to 10 results of one type.
func searchAll(args []string) (any, error) {
	if len(args) == 0 || strings.TrimSpace(args[0]) == "" {
		return nil, errors.New("search needs a query")
	}
	kind := "track"
	if len(args) > 1 && args[1] != "" {
		kind = args[1]
	}
	if !slices.Contains([]string{"track", "album", "artist", "playlist"}, kind) {
		return nil, fmt.Errorf("search type is track, album, artist or playlist, not %q", kind)
	}
	status, data, err := call("GET", "/search?"+url.Values{"q": {args[0]}, "type": {kind}, "limit": {"10"}}.Encode(), nil)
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
		Albums struct {
			Items []spotifyTrack `json:"items"`
		} `json:"albums"`
		Artists struct {
			Items []struct {
				URI  string `json:"uri"`
				Name string `json:"name"`
			} `json:"items"`
		} `json:"artists"`
		Playlists struct {
			Items []*spotifyPlaylist `json:"items"`
		} `json:"playlists"`
	}
	err = json.Unmarshal(data, &r)
	if err != nil {
		return nil, err
	}
	out := []any{}
	switch kind {
	case "track":
		for _, t := range r.Tracks.Items {
			out = append(out, t.out())
		}
	case "album":
		// An album has the same uri, name and artists as a track.
		for _, a := range r.Albums.Items {
			out = append(out, a.out())
		}
	case "artist":
		for _, a := range r.Artists.Items {
			out = append(out, map[string]string{"uri": a.URI, "name": a.Name})
		}
	case "playlist":
		// Search returns null for playlists it can't show.
		for _, p := range r.Playlists.Items {
			if p != nil {
				out = append(out, p.out(""))
			}
		}
	}
	return out, nil
}

type spotifyPlaylist struct {
	ID    string `json:"id"`
	URI   string `json:"uri"`
	Name  string `json:"name"`
	Owner struct {
		ID          string `json:"id"`
		DisplayName string `json:"display_name"`
	} `json:"owner"`
	Items *struct {
		Total int `json:"total"`
	} `json:"items"`
}

type playlistOut struct {
	ID     string `json:"id"`
	URI    string `json:"uri"`
	Name   string `json:"name"`
	Owner  string `json:"owner"`
	Mine   bool   `json:"mine"`
	Tracks *int   `json:"tracks,omitempty"`
	Folder string `json:"folder,omitempty"`
}

func (p spotifyPlaylist) out(me string) playlistOut {
	o := playlistOut{ID: p.ID, URI: p.URI, Name: p.Name, Owner: p.Owner.DisplayName, Mine: me != "" && p.Owner.ID == me}
	if p.Items != nil {
		o.Tracks = &p.Items.Total
	}
	return o
}

// me is the logged-in user's ID, asked once and kept in the config.
func me() (string, error) {
	c, err := load()
	if err != nil {
		return "", err
	}
	if c.UserID != "" {
		return c.UserID, nil
	}
	status, data, err := call("GET", "/me", nil)
	if err != nil {
		return "", err
	}
	if status != 200 {
		return "", apiError(status, data)
	}
	var u struct {
		ID string `json:"id"`
	}
	json.Unmarshal(data, &u)
	c, err = load()
	if err != nil {
		return "", err
	}
	c.UserID = u.ID
	return u.ID, save(c)
}

// playlists lists the user's playlists, theirs and the ones they follow.
func playlists() ([]playlistOut, error) {
	user, err := me()
	if err != nil {
		return nil, err
	}
	out := []playlistOut{}
	next := "/me/playlists?limit=50"
	for next != "" && len(out) < 200 {
		status, data, err := call("GET", next, nil)
		if err != nil {
			return nil, err
		}
		if status != 200 {
			return nil, apiError(status, data)
		}
		var page struct {
			Items []*spotifyPlaylist `json:"items"`
			Next  string             `json:"next"`
		}
		err = json.Unmarshal(data, &page)
		if err != nil {
			return nil, err
		}
		for _, p := range page.Items {
			if p != nil {
				out = append(out, p.out(user))
			}
		}
		next = strings.TrimPrefix(page.Next, api)
	}
	// In the library's order, with folders, when the Spotify app knows them.
	order, folder := libraryOrder(user)
	for i := range out {
		out[i].Folder = folder[out[i].URI]
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, okA := order[out[i].URI]
		b, okB := order[out[j].URI]
		if okA != okB {
			return okA
		}
		return a < b
	})
	return out, nil
}

// playlistID takes a playlist ID, URI or link.
func playlistID(s string) string {
	uri := asURI(s)
	if uriKind(uri) == "playlist" {
		return strings.Split(uri, ":")[2]
	}
	return strings.TrimSpace(s)
}

// playlistItems lists a playlist's tracks. Spotify only shows them for
// playlists the user owns or collaborates on.
func playlistItems(args []string) ([]trackOut, error) {
	if len(args) != 1 {
		return nil, errors.New("playlist takes one playlist")
	}
	out := []trackOut{}
	next := "/playlists/" + url.PathEscape(playlistID(args[0])) + "/items?limit=50"
	for next != "" && len(out) < 500 {
		status, data, err := call("GET", next, nil)
		if err != nil {
			return nil, err
		}
		if status == 403 || status == 404 {
			return nil, errors.New("Spotify only shows the tracks of playlists you own or collaborate on")
		}
		if status != 200 {
			return nil, apiError(status, data)
		}
		var page struct {
			Items []struct {
				Item *spotifyTrack `json:"item"`
			} `json:"items"`
			Next string `json:"next"`
		}
		err = json.Unmarshal(data, &page)
		if err != nil {
			return nil, err
		}
		for _, i := range page.Items {
			if i.Item != nil {
				out = append(out, i.Item.out())
			}
		}
		next = strings.TrimPrefix(page.Next, api)
	}
	return out, nil
}

// created.json lists the playlists shepherdr made. Without --any, add only
// adds to these, so an agent can't change playlists you made yourself.
func createdFile() string {
	return filepath.Join(dir(), "created.json")
}

func created() []string {
	var ids []string
	data, err := os.ReadFile(createdFile())
	if err == nil {
		json.Unmarshal(data, &ids)
	}
	return ids
}

func createPlaylist(args []string) (map[string]any, error) {
	fs := flag.NewFlagSet("create-playlist", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	name := fs.String("name", "", "")
	description := fs.String("description", "", "")
	err := fs.Parse(args)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(*name) == "" {
		return nil, errors.New("a playlist needs a name")
	}
	uris, missing, err := tracks(fs.Args())
	if err != nil {
		return nil, err
	}
	status, data, err := call("POST", "/me/playlists", map[string]any{"name": *name, "description": *description, "public": false})
	if err != nil {
		return nil, err
	}
	if status >= 300 {
		return nil, apiError(status, data)
	}
	var p spotifyPlaylist
	err = json.Unmarshal(data, &p)
	if err != nil {
		return nil, err
	}
	ids := append(created(), p.ID)
	data, _ = json.Marshal(ids)
	err = os.WriteFile(createdFile(), data, 0o600)
	if err != nil {
		return nil, err
	}
	err = addURIs(p.ID, uris)
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": p.ID, "uri": p.URI, "name": p.Name, "added": len(uris), "not_found": missing}, nil
}

func addToPlaylist(args []string) (map[string]any, error) {
	fs := flag.NewFlagSet("add", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	anyPlaylist := fs.Bool("any", false, "")
	err := fs.Parse(args)
	if err != nil {
		return nil, err
	}
	if fs.NArg() < 2 {
		return nil, errors.New("add takes a playlist and the tracks to add")
	}
	id := playlistID(fs.Arg(0))
	if !*anyPlaylist && !slices.Contains(created(), id) {
		return nil, errors.New("shepherdr only adds to playlists it created; add to your own playlists from the Spotify panel")
	}
	uris, missing, err := tracks(fs.Args()[1:])
	if err != nil {
		return nil, err
	}
	err = addURIs(id, uris)
	if err != nil {
		return nil, err
	}
	return map[string]any{"added": len(uris), "not_found": missing}, nil
}

// removeFromPlaylist takes tracks out of a playlist, every copy of each.
// Like add, only from playlists shepherdr created unless --any.
func removeFromPlaylist(args []string) (map[string]any, error) {
	fs := flag.NewFlagSet("remove", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	anyPlaylist := fs.Bool("any", false, "")
	err := fs.Parse(args)
	if err != nil {
		return nil, err
	}
	if fs.NArg() < 2 {
		return nil, errors.New("remove takes a playlist and the tracks to remove")
	}
	id := playlistID(fs.Arg(0))
	if !*anyPlaylist && !slices.Contains(created(), id) {
		return nil, errors.New("shepherdr only removes from playlists it created; remove from your own playlists in the Spotify panel")
	}
	var items []map[string]string
	for _, item := range fs.Args()[1:] {
		uri := asURI(item)
		if uriKind(uri) != "track" && uriKind(uri) != "episode" {
			return nil, fmt.Errorf("%s is not a track URI", item)
		}
		items = append(items, map[string]string{"uri": uri})
	}
	status, data, err := call("DELETE", "/playlists/"+url.PathEscape(id)+"/items", map[string]any{"items": items})
	if err != nil {
		return nil, err
	}
	if status >= 300 {
		return nil, apiError(status, data)
	}
	return map[string]any{"removed": len(items)}, nil
}

// playIn plays a playlist starting at one of its tracks.
func playIn(args []string) (map[string]any, error) {
	if len(args) != 2 {
		return nil, errors.New("play-in takes a playlist and a track URI")
	}
	context := "spotify:playlist:" + playlistID(args[0])
	err := control("PUT", "/me/player/play", map[string]any{"context_uri": context, "offset": map[string]string{"uri": args[1]}})
	if err != nil {
		return nil, err
	}
	return map[string]any{"playing": args[1], "in": context}, nil
}

func addURIs(id string, uris []string) error {
	if len(uris) == 0 {
		return nil
	}
	status, data, err := call("POST", "/playlists/"+url.PathEscape(id)+"/items", map[string]any{"uris": uris})
	if err != nil {
		return err
	}
	if status >= 300 {
		return apiError(status, data)
	}
	return nil
}
