// shepherdr-spotify is the Spotify side of the shepherdr-spotify panel and of
// its shepherdr MCP tools (mcp.json): it logs in (PKCE, so no client secret),
// reads what's playing, controls playback and manages playlists through the
// Web API. Every command prints JSON on stdout; a failure prints
// {"error": "...", "login": true|false} and exits 1.
//
//	shepherdr-spotify login [client-id]
//	shepherdr-spotify now | pause | next | prev | devices | playlists
//	shepherdr-spotify play [item...]
//	shepherdr-spotify play-in <playlist> <track-uri>
//	shepherdr-spotify mode <playlist> random|loop|discover
//	shepherdr-spotify discover <playlist>
//	shepherdr-spotify suggest <playlist> [n]
//	shepherdr-spotify queue <item>
//	shepherdr-spotify search <query> [track|album|artist|playlist]
//	shepherdr-spotify playlist <playlist>
//	shepherdr-spotify create-playlist --name <name> [--description <text>] [item...]
//	shepherdr-spotify add [--any] <playlist> <item...>
//	shepherdr-spotify remove [--any] <playlist> <track-uri...>
//	shepherdr-spotify volume <0-100>
//	shepherdr-spotify transfer <device-id | mac>
//
// An item is a Spotify URI or open.spotify.com link, or search text such as
// "Drexciya Bubble Metropolis" that stands for the first track it finds.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"time"
)

const (
	redirect = "http://127.0.0.1:8888/callback"
	scopes   = "user-read-playback-state user-modify-playback-state user-read-currently-playing " +
		"playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public"
	api = "https://api.spotify.com/v1"
)

// errLogin means there is no usable login: the panel shows its login form.
var errLogin = errors.New("not logged in to Spotify: log in from the Spotify panel in Herdr")

type config struct {
	ClientID     string    `json:"client_id"`
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token"`
	ExpiresAt    time.Time `json:"expires_at"`
	// Scopes is what the login allowed; a login from before playlists asks
	// to log in again.
	Scopes string `json:"scopes"`
	UserID string `json:"user_id,omitempty"`
}

func dir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "shepherdr-spotify")
}

func load() (config, error) {
	var c config
	data, err := os.ReadFile(filepath.Join(dir(), "config.json"))
	if err != nil {
		return c, errLogin
	}
	err = json.Unmarshal(data, &c)
	if err != nil || c.RefreshToken == "" || c.Scopes != scopes {
		return c, errLogin
	}
	return c, nil
}

func save(c config) error {
	err := os.MkdirAll(dir(), 0o700)
	if err != nil {
		return err
	}
	data, _ := json.MarshalIndent(c, "", "  ")
	return os.WriteFile(filepath.Join(dir(), "config.json"), data, 0o600)
}

func main() {
	if len(os.Args) < 2 {
		fail(errors.New("usage: see the comment at the top of main.go"))
	}
	var out any
	var err error
	switch os.Args[1] {
	case "login":
		id := ""
		if len(os.Args) > 2 {
			id = strings.TrimSpace(os.Args[2])
		}
		if id == "" {
			c, _ := load()
			id = c.ClientID
		}
		err = login(id)
	case "now":
		out, err = now()
	case "play":
		out, err = play(os.Args[2:])
	case "queue":
		out, err = queue(os.Args[2:])
	case "search":
		out, err = searchAll(os.Args[2:])
	case "playlists":
		out, err = playlists()
	case "playlist":
		out, err = playlistItems(os.Args[2:])
	case "create-playlist":
		out, err = createPlaylist(os.Args[2:])
	case "add":
		out, err = addToPlaylist(os.Args[2:])
	case "remove":
		out, err = removeFromPlaylist(os.Args[2:])
	case "play-in":
		out, err = playIn(os.Args[2:])
	case "mode":
		out, err = playMode(os.Args[2:])
	case "discover":
		out, err = discover(os.Args[2:])
	case "suggest":
		out, err = suggestCmd(os.Args[2:])
	case "pause":
		err = control("PUT", "/me/player/pause", nil)
	case "next":
		err = control("POST", "/me/player/next", nil)
	case "prev":
		err = control("POST", "/me/player/previous", nil)
	case "devices":
		out, err = devices()
	case "volume":
		if len(os.Args) < 3 {
			err = errors.New("volume needs a number from 0 to 100")
			break
		}
		err = control("PUT", "/me/player/volume?volume_percent="+url.QueryEscape(os.Args[2]), nil)
	case "transfer":
		if len(os.Args) < 3 {
			err = errors.New("transfer needs a device ID")
			break
		}
		err = transfer(os.Args[2])
	default:
		err = fmt.Errorf("unknown command %q", os.Args[1])
	}
	if err != nil {
		fail(err)
	}
	if out == nil {
		out = map[string]bool{"ok": true}
	}
	json.NewEncoder(os.Stdout).Encode(out)
}

// fail prints the error. With no usable login, "relogin" says a client ID is
// saved, so logging in again needs no setup.
func fail(err error) {
	c, _ := load()
	json.NewEncoder(os.Stdout).Encode(map[string]any{"error": err.Error(), "login": errors.Is(err, errLogin), "relogin": c.ClientID != ""})
	os.Exit(1)
}

// login runs the authorization code flow with PKCE: it opens the browser on
// Spotify's consent page and waits for the redirect on 127.0.0.1:8888.
func login(clientID string) error {
	if clientID == "" {
		return errors.New("login needs the app's client ID")
	}
	verifier := random(64)
	sum := sha256.Sum256([]byte(verifier))
	state := random(16)

	ln, err := net.Listen("tcp", "127.0.0.1:8888")
	if err != nil {
		return fmt.Errorf("port 8888 is busy: %w", err)
	}
	codes := make(chan string, 1)
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/callback" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		if q.Get("state") != state || q.Get("code") == "" {
			fmt.Fprintln(w, "Spotify didn't log in:", q.Get("error"))
			codes <- ""
			return
		}
		fmt.Fprintln(w, "Logged in to Spotify. You can close this tab.")
		codes <- q.Get("code")
	})}
	go srv.Serve(ln)
	defer srv.Shutdown(context.Background())

	auth := "https://accounts.spotify.com/authorize?" + url.Values{
		"client_id":             {clientID},
		"response_type":         {"code"},
		"redirect_uri":          {redirect},
		"scope":                 {scopes},
		"state":                 {state},
		"code_challenge_method": {"S256"},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(sum[:])},
	}.Encode()
	err = exec.Command("open", auth).Run()
	if err != nil {
		return err
	}

	var code string
	select {
	case code = <-codes:
	case <-time.After(3 * time.Minute):
		return errors.New("timed out waiting for Spotify")
	}
	if code == "" {
		return errors.New("Spotify login was cancelled")
	}
	c := config{ClientID: clientID, Scopes: scopes}
	err = token(&c, url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {redirect},
		"client_id":     {clientID},
		"code_verifier": {verifier},
	})
	if err != nil {
		return err
	}
	return save(c)
}

func random(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)[:n]
}

// token asks Spotify's token endpoint for an access token and keeps it in c.
func token(c *config, form url.Values) error {
	resp, err := http.PostForm("https://accounts.spotify.com/api/token", form)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var t struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		Error        string `json:"error_description"`
	}
	err = json.NewDecoder(resp.Body).Decode(&t)
	if err != nil {
		return err
	}
	if resp.StatusCode != 200 {
		if resp.StatusCode == 400 && form.Get("grant_type") == "refresh_token" {
			return errLogin
		}
		return fmt.Errorf("Spotify login failed: %s", t.Error)
	}
	c.AccessToken = t.AccessToken
	if t.RefreshToken != "" {
		c.RefreshToken = t.RefreshToken
	}
	c.ExpiresAt = time.Now().Add(time.Duration(t.ExpiresIn) * time.Second)
	return nil
}

// call makes one Web API request, refreshing the access token first when it
// is about to expire. It returns the status and the body.
func call(method, path string, body any) (int, []byte, error) {
	c, err := load()
	if err != nil {
		return 0, nil, err
	}
	if time.Until(c.ExpiresAt) < time.Minute {
		err = token(&c, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {c.RefreshToken}, "client_id": {c.ClientID}})
		if err != nil {
			return 0, nil, err
		}
		err = save(c)
		if err != nil {
			return 0, nil, err
		}
	}
	var reader io.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, api+path, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.AccessToken)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, err
	}
	if resp.StatusCode == 401 {
		return resp.StatusCode, data, errLogin
	}
	return resp.StatusCode, data, nil
}

// apiError turns a Spotify error body into a short message.
func apiError(status int, data []byte) error {
	var e struct {
		Error struct {
			Message string `json:"message"`
			Reason  string `json:"reason"`
		} `json:"error"`
	}
	json.Unmarshal(data, &e)
	switch {
	case e.Error.Reason == "PREMIUM_REQUIRED":
		return errors.New("Spotify Premium is needed to control playback")
	case e.Error.Reason == "NO_ACTIVE_DEVICE":
		return errors.New("no Spotify device is open")
	case status == 429:
		return errors.New("Spotify says too many requests; try again in a minute")
	case e.Error.Message != "":
		return errors.New(e.Error.Message)
	}
	return fmt.Errorf("Spotify answered %d", status)
}

type nowPlaying struct {
	Active   bool   `json:"active"`
	Playing  bool   `json:"playing"`
	Track    string `json:"track,omitempty"`
	Artist   string `json:"artist,omitempty"`
	Album    string `json:"album,omitempty"`
	Progress int    `json:"progress"`
	Duration int    `json:"duration"`
	Device   string `json:"device,omitempty"`
	Type     string `json:"type,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Volume   *int   `json:"volume,omitempty"`
	Cover    string `json:"cover,omitempty"`
	URI      string `json:"uri,omitempty"`
	// Context is the album or playlist it plays from.
	Context string `json:"context,omitempty"`
	Shuffle bool   `json:"shuffle"`
	Repeat  string `json:"repeat,omitempty"`
}

func now() (nowPlaying, error) {
	var n nowPlaying
	status, data, err := call("GET", "/me/player", nil)
	if err != nil {
		return n, err
	}
	if status == 204 {
		return n, nil
	}
	if status != 200 {
		return n, apiError(status, data)
	}
	var p struct {
		IsPlaying bool          `json:"is_playing"`
		Shuffle   bool          `json:"shuffle_state"`
		Repeat    string        `json:"repeat_state"`
		Progress  int           `json:"progress_ms"`
		Device    spotifyDevice `json:"device"`
		Context   struct {
			URI string `json:"uri"`
		} `json:"context"`
		Item struct {
			URI      string `json:"uri"`
			Name     string `json:"name"`
			Duration int    `json:"duration_ms"`
			Album    struct {
				Name   string `json:"name"`
				Images []struct {
					URL   string `json:"url"`
					Width int    `json:"width"`
				} `json:"images"`
			} `json:"album"`
			Artists []struct {
				Name string `json:"name"`
			} `json:"artists"`
		} `json:"item"`
	}
	err = json.Unmarshal(data, &p)
	if err != nil {
		return n, err
	}
	var artists []string
	for _, a := range p.Item.Artists {
		artists = append(artists, a.Name)
	}
	cover := ""
	for _, img := range p.Item.Album.Images {
		if cover == "" || img.Width >= 200 {
			cover = img.URL
		}
	}
	return nowPlaying{
		Active:   true,
		Playing:  p.IsPlaying,
		Track:    p.Item.Name,
		Artist:   strings.Join(artists, ", "),
		Album:    p.Item.Album.Name,
		Progress: p.Progress,
		Duration: p.Item.Duration,
		Device:   p.Device.label(),
		Type:     p.Device.Type,
		Kind:     kind(p.Device.Type),
		Volume:   p.Device.volume(),
		Cover:    saveCover(cover),
		URI:      p.Item.URI,
		Context:  p.Context.URI,
		Shuffle:  p.Shuffle,
		Repeat:   p.Repeat,
	}, nil
}

// saveCover downloads the album cover once and returns its path for the
// panel's image(), which only reads files under ~/.config/herdr-app. It keeps
// only the latest cover; a cover it can't get is "", and the panel draws none.
func saveCover(u string) string {
	if u == "" {
		return ""
	}
	home, _ := os.UserHomeDir()
	covers := filepath.Join(home, ".config", "herdr-app", "data", "shepherdr-spotify")
	name := path.Base(u) + ".jpg"
	rel := "data/shepherdr-spotify/" + name
	_, err := os.Stat(filepath.Join(covers, name))
	if err == nil {
		return rel
	}
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Get(u)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 {
		return ""
	}
	err = os.MkdirAll(covers, 0o700)
	if err != nil {
		return ""
	}
	old, _ := filepath.Glob(filepath.Join(covers, "*.jpg"))
	for _, f := range old {
		os.Remove(f)
	}
	tmp := filepath.Join(covers, ".download")
	err = os.WriteFile(tmp, data, 0o600)
	if err != nil {
		return ""
	}
	err = os.Rename(tmp, filepath.Join(covers, name))
	if err != nil {
		return ""
	}
	return rel
}

// control sends a player command. With no device playing, it sends it to
// this Mac, opening the Spotify app in the background if it isn't running.
func control(method, path string, body any) error {
	status, data, err := call(method, path, body)
	if err != nil {
		return err
	}
	if status < 300 {
		return nil
	}
	if status != 404 {
		return apiError(status, data)
	}
	mac, err := computer()
	if err != nil {
		return err
	}
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	status, data, err = call(method, path+sep+"device_id="+url.QueryEscape(mac), body)
	if err != nil {
		return err
	}
	if status >= 300 {
		return apiError(status, data)
	}
	return nil
}

type spotifyDevice struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Type             string `json:"type"`
	IsActive         bool   `json:"is_active"`
	IsRestricted     bool   `json:"is_restricted"`
	IsPrivateSession bool   `json:"is_private_session"`
	SupportsVolume   bool   `json:"supports_volume"`
	VolumePercent    *int   `json:"volume_percent"`
}

// kind says what sort of device a Spotify device type is.
func kind(t string) string {
	kinds := map[string]string{
		"Computer": "Computer", "Smartphone": "Phone", "Tablet": "Tablet", "Speaker": "Speaker",
		"TV": "TV", "AVR": "AV receiver", "STB": "TV box", "AudioDongle": "Audio dongle",
		"GameConsole": "Game console", "CastVideo": "Chromecast", "CastAudio": "Cast speaker",
		"Automobile": "Car", "Smartwatch": "Watch",
	}
	k := kinds[t]
	if k == "" {
		return t
	}
	return k
}

// label is the device's name, or its kind when Spotify only gives an ID for
// a name, as it does for some receivers.
func (d spotifyDevice) label() string {
	hex := len(d.Name) >= 32
	for _, r := range d.Name {
		if !strings.ContainsRune("0123456789abcdef", r) {
			hex = false
			break
		}
	}
	if !hex {
		return d.Name
	}
	return kind(d.Type) + " " + d.Name[:4]
}

// volume is nil when the device can't change its volume.
func (d spotifyDevice) volume() *int {
	if !d.SupportsVolume {
		return nil
	}
	return d.VolumePercent
}

func listDevices() ([]spotifyDevice, error) {
	status, data, err := call("GET", "/me/player/devices", nil)
	if err != nil {
		return nil, err
	}
	if status != 200 {
		return nil, apiError(status, data)
	}
	var d struct {
		Devices []spotifyDevice `json:"devices"`
	}
	err = json.Unmarshal(data, &d)
	if err != nil {
		return nil, err
	}
	return d.Devices, nil
}

type deviceOut struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Type    string `json:"type"`
	Kind    string `json:"kind"`
	Active  bool   `json:"active"`
	Private bool   `json:"private,omitempty"`
	Volume  *int   `json:"volume,omitempty"`
}

// devices lists where Spotify can play. A computer that isn't running
// Spotify isn't listed, so "This Mac" (ID "mac") is added when none is.
func devices() ([]deviceOut, error) {
	list, err := listDevices()
	if err != nil {
		return nil, err
	}
	out := []deviceOut{}
	computer := false
	for _, d := range list {
		if d.IsRestricted {
			continue
		}
		computer = computer || d.Type == "Computer"
		out = append(out, deviceOut{ID: d.ID, Name: d.label(), Type: d.Type, Kind: kind(d.Type), Active: d.IsActive, Private: d.IsPrivateSession, Volume: d.volume()})
	}
	if !computer {
		out = append([]deviceOut{{ID: "mac", Name: "This Mac", Type: "Computer", Kind: "Opens Spotify here"}}, out...)
	}
	return out, nil
}

// transfer moves playback to a device and plays there. "mac" opens Spotify
// on this computer first.
func transfer(id string) error {
	if id == "mac" {
		mac, err := computer()
		if err != nil {
			return err
		}
		id = mac
	}
	return control("PUT", "/me/player", map[string]any{"device_ids": []string{id}, "play": true})
}

// computer returns this computer's Spotify device, opening the Spotify app in
// the background when it isn't running.
func computer() (string, error) {
	opened := false
	deadline := time.Now().Add(20 * time.Second)
	for {
		list, err := listDevices()
		if err != nil {
			return "", err
		}
		for _, d := range list {
			if d.Type == "Computer" {
				return d.ID, nil
			}
		}
		if time.Now().After(deadline) {
			return "", errors.New("Spotify didn't start on this Mac: open it and try again")
		}
		if !opened {
			exec.Command("open", "-g", "-a", "Spotify").Run()
			opened = true
		}
		time.Sleep(2 * time.Second)
	}
}

// search returns the URI of the first track that matches q, or "".
func search(q string) (string, error) {
	status, data, err := call("GET", "/search?"+url.Values{"q": {q}, "type": {"track"}, "limit": {"1"}}.Encode(), nil)
	if err != nil {
		return "", err
	}
	if status != 200 {
		return "", apiError(status, data)
	}
	var r struct {
		Tracks struct {
			Items []struct {
				URI string `json:"uri"`
			} `json:"items"`
		} `json:"tracks"`
	}
	json.Unmarshal(data, &r)
	if len(r.Tracks.Items) == 0 {
		return "", nil
	}
	return r.Tracks.Items[0].URI, nil
}
