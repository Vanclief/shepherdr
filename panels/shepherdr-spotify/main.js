// Spotify, built around moods: a mood is one of your playlists. Pick one, find
// songs like it, and add or remove each with one click. On top, a compact
// player: what's playing, play/pause/skip, the volume and where it plays.
// The shepherdr-spotify helper next to this file (Go, built by install.sh)
// logs in and talks to Spotify's Web API; this view runs it.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Slider, SliderState, SliderTrack, SliderIndicator, SliderThumb } from "gpui-base";
import { exec, theme, checking, layout, appHome, shared, setShared } from "herdr";

const DASHBOARD = "https://developer.spotify.com/dashboard";
const REDIRECT = "http://127.0.0.1:8888/callback";
const MOOD_KEY = "shepherdr-spotify.mood";
// The theme has no pink: its magenta reads as lavender.
const PINK = "#f472b6";
const icon = (name) => `mods/shepherdr-spotify/${name}.svg`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Polls only while the side panel shows this mod.
function shown() {
  const root = layout(), panel = find(root, "panel");
  return Boolean(panel && !panel.hidden && find(root, "panel-body")?.active === "spotify");
}

const ICONS = { Computer: "computer", Smartphone: "phone", Tablet: "phone", TV: "tv", AVR: "tv", STB: "tv", CastVideo: "tv" };
const deviceIcon = (type) => icon(ICONS[type] ?? "device");

const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const hours = (ms) => {
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};

const firstArtist = (artists) => (artists ?? "").split(", ")[0];

export default class Spotify extends View {
  init(_props, cx) {
    this.now = null;        // what `shepherdr-spotify now` printed
    this.at = 0;            // when it printed it
    this.login = false;     // no login yet: show the form
    this.relogin = false;   // a client ID is saved: logging in again is one button
    this.error = null;
    this.busy = null;       // the player command running
    this.loading = false;
    this.clientId = InputState.new({ placeholder: "Client ID" });
    this.devices = null;    // the device list, while it's open

    this.volumeAt = 0;      // when the volume was last set here
    this.volumeWant = null;
    this.volumeSending = false;
    // Sent while dragging, not only on release, so the sound follows the knob.
    this.volume = SliderState.new({ min: 0, max: 100, step: 5 });
    this.volume.on("change", (v, cx) => { this.setVolume(cx, v); cx.notify(); });
    this.volume.on("release", (v, cx) => this.setVolume(cx, v));

    this.moods = null;      // your own playlists
    this.moodsAt = 0;
    this.tracks = null;     // the mood's tracks
    this.tracksFor = null;  // which mood they are
    this.tracksAt = 0;
    this.removed = new Set(); // removed here: kept in the list, dim, to add back
    this.pending = new Set(); // adds and removes on their way
    this.picking = false;   // the mood list is open
    this.openFolders = {};  // folders opened or closed by hand
    this.creating = false;  // typing a new mood's name
    this.newMood = InputState.new({ placeholder: "Mood name, e.g. Night drive" });
    this.newMood.on("submit", (_e, cx) => this.createMood(cx));

    this.query = InputState.new({ placeholder: "Find songs" });
    this.results = null;    // search results, while there's a query
    this.searched = "";
    this.query.on("change", (_e, cx) => {
      const q = this.query.value().trim();
      if (!q) { this.results = null; this.searched = ""; cx.notify(); return; }
      // Searches once typing pauses: each search is a Spotify request.
      cx.timer.after(450, (cx) => { if (this.query.value().trim() === q) this.search(cx, q); });
    });
    this.query.on("submit", (_e, cx) => this.search(cx, this.query.value().trim()));
    this.query.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });

    if (checking()) return;
    cx.timer.every(5000, (cx) => {
      if (!shown()) return;
      this.load(cx);
      if (this.login) return;
      if (Date.now() - this.moodsAt > 120000) this.loadMoods(cx);
      // Picks up songs added elsewhere (an agent, the Spotify app).
      if (this.moodId() && Date.now() - this.tracksAt > 60000 && !this.pending.size) this.loadTracks(cx);
    });
    // Moves the progress bar between polls.
    cx.timer.every(1000, (cx) => { if (this.now?.playing && shown()) cx.notify(); });
  }

  helper(args, timeout = 30000) {
    return exec(`${appHome()}/mods/shepherdr-spotify/shepherdr-spotify`, args, { timeout })
      .then((r) => {
        try { return JSON.parse(r.stdout); } catch { return { error: r.stderr.trim().split("\n")[0] || "shepherdr-spotify failed" }; }
      })
      .catch((e) => ({ error: /ENOENT|not found|No such file/i.test(String(e)) ? "Run install.sh to build the Spotify helper (needs Go)" : String(e.message ?? e) }));
  }

  // load, loadMoods and loadTracks are also called while drawing, so they
  // change state but only ask to redraw once their answer is back.
  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      const out = await this.helper(["now"]);
      this.loading = false;
      this.login = Boolean(out.login);
      this.relogin = Boolean(out.relogin);
      // The login form explains a missing login; other errors show.
      if (out.error) { if (!this.busy) this.error = out.login ? null : out.error; } else { this.now = out; this.at = Date.now(); }
      // Spotify reports a new volume a few seconds late: don't jump back meanwhile.
      if (out.volume != null && !this.volumeSending && Date.now() - this.volumeAt > 4000) this.volume.set_value(out.volume);
      cx.notify();
    });
  }

  loadMoods(cx) {
    if (this.moodsLoading) return;
    this.moodsLoading = true;
    this.moodsAt = Date.now();
    cx.spawn(async (cx) => {
      const out = await this.helper(["playlists"]);
      this.moodsLoading = false;
      if (out.error) { if (!out.login) this.error = out.error; } else this.moods = out.filter((p) => p.mine);
      cx.notify();
    });
  }

  loadTracks(cx) {
    const id = this.moodId();
    if (!id || this.tracksLoading) return;
    this.tracksLoading = true;
    this.tracksAt = Date.now();
    cx.spawn(async (cx) => {
      const out = await this.helper(["playlist", id], 60000);
      this.tracksLoading = false;
      if (id !== this.moodId()) return;
      if (out.error) this.error = out.error;
      else {
        this.tracks = out;
        // A removed song stays (dim) only until Spotify's list agrees.
        this.removed = new Set([...this.removed].filter((uri) => out.some((tr) => tr.uri === uri)));
      }
      this.tracksFor = id;
      cx.notify();
    });
  }

  // The mood: the one picked last, else the playlist playing if it's yours,
  // else your first.
  moodId() {
    const moods = this.moods ?? [];
    const saved = shared(MOOD_KEY);
    if (moods.some((p) => p.id === saved)) return saved;
    const playing = moods.find((p) => p.uri === this.now?.context);
    return (playing ?? moods[0])?.id ?? null;
  }

  mood() {
    const id = this.moodId();
    return (this.moods ?? []).find((p) => p.id === id) ?? null;
  }

  pickMood(cx, id) {
    setShared(MOOD_KEY, id);
    this.picking = false;
    this.tracks = null;
    this.tracksFor = null;
    this.suggestions = null;
    this.removed = new Set();
    this.loadTracks(cx);
    cx.notify();
  }

  createMood(cx) {
    const name = this.newMood.value().trim();
    if (!name || this.busy) return;
    this.busy = "create";
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.helper(["create-playlist", `--name=${name}`]);
      this.busy = null;
      if (out.error) this.error = out.error;
      else {
        this.newMood.set_value("");
        this.creating = false;
        this.moods = [{ id: out.id, uri: out.uri, name: out.name, mine: true, tracks: 0 }, ...(this.moods ?? [])];
        this.pickMood(cx, out.id);
      }
      cx.notify();
    });
  }

  search(cx, q) {
    if (!q || q === this.searched) return;
    this.searched = q;
    this.searching = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.helper(["search", q]);
      if (q !== this.searched) return;
      this.searching = false;
      if (out.error) this.error = out.error; else this.results = out;
      cx.notify();
    });
  }

  seek(cx, artist) {
    this.query.set_value(artist);
    this.search(cx, artist);
  }

  clearSearch(cx) {
    this.query.set_value("");
    this.results = null;
    this.searched = "";
    this.searching = false;
    cx.notify();
  }

  inMood(uri) {
    return Boolean(this.tracks?.some((tr) => tr.uri === uri)) && !this.removed.has(uri);
  }

  // Adds the track to the mood, or removes it. The button flips at once and
  // flips back if Spotify says no.
  toggle(cx, track) {
    const mood = this.mood();
    if (!mood || !track?.uri || this.pending.has(track.uri) || this.tracksFor !== mood.id) return;
    const adding = !this.inMood(track.uri);
    this.pending.add(track.uri);
    if (adding) {
      this.removed.delete(track.uri);
      if (!this.tracks.some((tr) => tr.uri === track.uri)) this.tracks = [...this.tracks, track];
    } else this.removed.add(track.uri);
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.helper([adding ? "add" : "remove", "--any", mood.id, track.uri]);
      this.pending.delete(track.uri);
      if (out.error) {
        this.error = out.error;
        if (adding) this.removed.add(track.uri); else this.removed.delete(track.uri);
      }
      cx.notify();
    });
  }

  command(cx, args, timeout) {
    if (this.busy) return;
    this.busy = args[0];
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.helper(args, timeout);
      this.busy = null;
      if (out.error) { this.error = out.login ? null : out.error; if (out.login) this.login = true; }
      else if (args[0] === "login") { this.login = false; this.loadMoods(cx); }
      cx.notify();
      cx.timer.after(500, (cx) => this.load(cx));
    });
  }

  // One volume request at a time; when it's back, the latest value goes next,
  // so a drag sends as fast as Spotify answers and ends on where the knob is.
  setVolume(cx, v) {
    this.volumeWant = Math.round(v);
    this.volumeAt = Date.now();
    if (this.volumeSending) return;
    this.volumeSending = true;
    cx.spawn(async (cx) => {
      let sent = null;
      while (this.volumeWant !== sent) {
        sent = this.volumeWant;
        const out = await this.helper(["volume", String(sent)]);
        if (out.error) { this.error = out.error; break; }
      }
      this.volumeSending = false;
      this.volumeAt = Date.now();
      cx.notify();
    });
  }

  toggleDevices(cx) {
    if (this.devices) { this.devices = null; cx.notify(); return; }
    this.devices = [];
    cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.helper(["devices"]);
      if (!this.devices) return;
      if (out.error) { this.error = out.error; this.devices = null; } else this.devices = out;
      cx.notify();
    });
  }

  // The button says what a click does: Add when the song isn't in the mood,
  // Remove when it is.
  actionButton(t, id, track) {
    const mood = this.mood();
    const remove = this.inMood(track.uri);
    const ready = Boolean(mood && this.tracksFor === mood.id);
    const green = t.ansi2;
    return div().id(id).h(24).w(68).flex_none().flex().items_center().justify_center().gap(4).rounded(12).cursor_pointer()
      .text_size(11.5).font_semibold()
      .bg(remove ? "#00000000" : `${green}26`).text_color(remove ? t.dim : green)
      .opacity(!ready || this.pending.has(track.uri) ? 0.5 : 1)
      .hover((s) => remove ? s.bg(`${t.blocked}26`).text_color(t.blocked) : s.bg(green).text_color(t.background))
      .tooltip(!mood ? "Pick a mood first" : remove ? `Remove from ${mood.name}` : `Add to ${mood.name}`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(cx, track); })
      .when(!remove, (el) => el.child(svg(icon("plus")).size(11)))
      .child(remove ? "Remove" : "Add");
  }

  // kind: "mood" (a song in the mood; plays the mood from it), or "search"
  // and "suggest" (play just it).
  trackRow(t, track, kind, index) {
    const playing = this.now?.uri === track.uri;
    const gone = kind === "mood" && this.removed.has(track.uri);
    const mood = this.mood();
    const green = t.ansi2;
    return h_flex().id(`sp-t-${kind}-${index}`).h(44).px(10).gap(10).items_center().rounded(8).cursor_pointer()
      .when(playing, (el) => el.bg(`${green}1a`))
      .hover((s) => s.bg(t.hover))
      .tooltip(kind === "mood" ? `Play ${mood?.name} from here` : "Play")
      .on_click((_e, cx) => kind === "mood" && mood ? this.command(cx, ["play-in", mood.id, track.uri]) : this.command(cx, ["play", track.uri]))
      .when(playing, (el) => el.child(svg(icon("volume")).size(14).flex_none().text_color(green)))
      .child(v_flex().flex_1().min_w(0).opacity(gone ? 0.45 : 1)
        .child(div().truncate().text_size(12.5).font_medium().text_color(playing ? green : t.foreground).child(track.name))
        .child(div().truncate().text_size(11).text_color(t.dim).child(track.artists)))
      .when(Boolean(track.duration), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(clock(track.duration))))
      .child(this.actionButton(t, `sp-tg-${kind}-${index}`, track));
  }

  // The compact player: song, controls, volume.
  player(t) {
    const n = this.now;
    const green = t.ansi2;
    const progress = n?.duration ? Math.min(1, (n.progress + (n.playing ? Date.now() - this.at : 0)) / n.duration) : 0;
    const level = this.volume.value();
    const inMood = Boolean(n?.uri) && this.inMood(n.uri);
    const ghost = (id, name, onClick, tip) => div().id(id).size(30).flex_none().flex().items_center().justify_center().rounded(15).cursor_pointer()
      .text_color(t.muted).hover((s) => s.text_color(t.foreground).bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => onClick(cx)).child(svg(icon(name)).size(14));

    return v_flex().flex_none().px(14).pt(14).pb(12).gap(10)
      .child(h_flex().gap(12).items_center().min_w(0)
        .child(n?.cover
          ? image(n.cover).size(60).flex_none().rounded(8)
          : div().size(60).flex_none().rounded(8).border_1().border_dashed().border_color(t.border).flex().items_center().justify_center()
            .child(svg(icon("music")).size(22).text_color(t.dim)))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().truncate().text_size(15).font_semibold().child(n?.track || "—"))
          .child(div().truncate().text_size(12.5).text_color(t.muted).child(n?.artist || "—")))
        .when(inMood, (el) => el.child(this.songToggle(t).self_start())))
      .child(h_flex().gap(8).items_center()
        .child(div().w(30).flex_none().text_size(10.5).text_color(t.dim).child(n?.duration ? clock(progress * n.duration) : ""))
        .child(div().flex_1().h(4).rounded(2).bg(t.border).child(div().h_full().rounded(2).bg(green).w(`${(progress * 100).toFixed(2)}%`)))
        .child(div().w(30).flex_none().text_right().text_size(10.5).text_color(t.dim).child(n?.duration ? clock(n.duration) : "")))
      .child(h_flex().gap(4).items_center()
        .child(ghost("sp-prev", "prev", (cx) => this.command(cx, ["prev"]), "Previous"))
        .child(div().id("sp-toggle").size(36).flex_none().flex().items_center().justify_center().rounded(18).cursor_pointer()
          .bg(t.foreground).text_color(t.background).hover((s) => s.opacity(0.85)).tooltip(n?.playing ? "Pause" : "Play")
          .on_click((_e, cx) => this.command(cx, [n?.playing ? "pause" : "play"]))
          .child(svg(icon(n?.playing ? "pause" : "play")).size(15)))
        .child(ghost("sp-next", "next", (cx) => this.command(cx, ["next"]), "Next"))
        .child(div().w(12))
        .child(svg(icon("volume")).size(15).flex_none().text_color(n?.volume != null ? t.muted : t.dim))
        .child(n?.volume != null
          ? div().flex_1().min_w(0).child(Slider.new(this.volume).child(
            SliderTrack.new(this.volume).flex().items_center().h(22).w_full().cursor_pointer().child(
              SliderIndicator.new(this.volume).relative().w_full().h(4).rounded(2).bg(t.border)
                .range_style((fill) => fill.rounded(2).bg(t.foreground))
                .child(SliderThumb.new(this.volume).size(12).rounded(6).bg(t.foreground).ml(-6).mt(-4)))))
          : div().flex_1().min_w(0).text_size(11).text_color(t.dim).child(n?.active ? "fixed" : "—"))
        .child(div().w(34).flex_none().text_right().text_size(11.5).font_medium().text_color(t.muted).child(n?.volume != null ? `${Math.round(level)}%` : "")))
      .when(Boolean(n?.uri) && !inMood, (el) => el.child(this.songToggle(t)));
  }

  // The song playing, in or out of the mood: a big green "Add me" row, or a
  // small "Remove me" in the corner when it's in.
  songToggle(t) {
    const n = this.now;
    const mood = this.mood();
    const track = { uri: n.uri, name: n.track, artists: n.artist, album: n.album, duration: n.duration };
    const remove = this.inMood(track.uri);
    const ready = Boolean(mood && this.tracksFor === mood.id);
    const green = t.ansi2;
    return h_flex().id("sp-song-toggle").flex_none().h(remove ? 26 : 40).px(remove ? 10 : 0).gap(remove ? 5 : 8).items_center().justify_center()
      .rounded(remove ? 13 : 10).cursor_pointer()
      .text_size(remove ? 11.5 : 14).font_semibold()
      .bg(remove ? `${t.blocked}1f` : green).text_color(remove ? t.blocked : t.background)
      .border_1().border_color(remove ? `${t.blocked}66` : green)
      .opacity(!ready || this.pending.has(track.uri) ? 0.5 : 1)
      .hover((s) => s.opacity(0.85))
      .tooltip(!mood ? "Pick a mood first" : remove ? `Remove from ${mood.name}` : `Add to ${mood.name}`)
      .on_click((_e, cx) => this.toggle(cx, track))
      .child(svg(icon(remove ? "close" : "plus")).size(remove ? 10 : 15))
      .child(remove ? "Remove me" : "Add me");
  }

  // Where it plays: a chip in the header; click for the device list.
  deviceChip(t) {
    const n = this.now;
    const moving = this.busy === "transfer";
    return h_flex().id("sp-device").h(26).max_w(200).px(8).gap(6).items_center().rounded(13).cursor_pointer()
      .border_1().border_color(this.devices ? t.foreground : t.border).hover((s) => s.bg(t.hover))
      .tooltip("Where it plays")
      .on_click((_e, cx) => this.toggleDevices(cx))
      .child(svg(deviceIcon(n?.type)).size(13).flex_none().text_color(t.muted))
      .child(div().min_w(0).truncate().text_size(11.5).child(moving ? "Moving…" : n?.device || "No device"))
      .child(svg(icon("chevron")).size(11).flex_none().text_color(t.dim));
  }

  deviceList(t) {
    return v_flex().flex_none().mx(12).mt(8).gap(1).p(4).rounded(7).border_1().border_color(t.border).bg(t.raised)
      .when(this.devices.length === 0, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("Looking…")))
      .children(this.devices.map((d) => h_flex().id(`sp-dev-${d.id}`).py(6).px(8).gap(10).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.devices = null; this.command(cx, ["transfer", d.id], 40000); })
        .child(svg(deviceIcon(d.type)).size(16).flex_none().text_color(d.active ? t.ansi2 : t.muted))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).font_medium().text_color(d.active ? t.ansi2 : t.foreground).child(d.name))
          .child(div().truncate().text_size(11).text_color(t.dim).child([d.kind, d.volume != null ? `${d.volume}%` : null, d.private ? "Private" : null].filter(Boolean).join(" · "))))
        .when(d.active, (el) => el.child(div().flex_none().text_size(11).font_medium().text_color(t.ansi2).child("Playing")))));
  }

  // Which mode the mood plays in now, from what Spotify reports: its
  // playlist shuffled is random, in order is loop; discover plays a list of
  // songs (no playlist) that this panel started.
  mode() {
    const mood = this.mood(), n = this.now;
    if (!mood || !n?.active) return null;
    if (n.context === mood.uri) return n.shuffle ? "random" : "loop";
    if (!n.context && this.discoverFor === mood.id) return "discover";
    return null;
  }

  playMode(cx, m) {
    const mood = this.mood();
    if (!mood) return;
    this.discoverFor = m === "discover" ? mood.id : null;
    this.command(cx, m === "discover" ? ["discover", mood.id] : ["mode", mood.id, m], 120000);
  }

  // The mood on top: an icon tile, its name, songs and length (click to pick
  // another), and the three ways to play it.
  moodHead(t) {
    const mood = this.mood();
    const tracks = mood && this.tracksFor === mood.id ? this.tracks : null;
    const kept = tracks?.filter((tr) => !this.removed.has(tr.uri)) ?? [];
    const length = kept.reduce((sum, tr) => sum + (tr.duration ?? 0), 0);
    const count = tracks ? kept.length : mood?.tracks;
    const current = this.mode();
    const starting = ["mode", "discover"].includes(this.busy);

    const MODES = [
      { id: "random", label: "Random", tip: "The mood's songs, shuffled", color: t.foreground },
      { id: "discover", label: "Discover", tip: "Only songs not in the mood that fit it, picked by Claude", color: PINK },
      { id: "loop", label: "Loop", tip: "The mood's songs in order, again and again", color: t.ansi4 },
    ];
    const modes = h_flex().h(36).p(3).gap(3).rounded(10).bg(t.raised)
      .children(MODES.map((m) => {
        const on = current === m.id;
        return h_flex().id(`sp-mode-${m.id}`).flex_1().h_full().gap(6).items_center().justify_center().rounded(8).cursor_pointer()
          .text_size(12).font_semibold()
          .bg(on ? m.color : "#00000000").text_color(on ? t.background : t.muted)
          .opacity(!mood || starting ? 0.6 : 1)
          .hover((s) => on ? s.opacity(0.9) : s.bg(t.hover).text_color(t.foreground))
          .tooltip(m.tip)
          .on_click((_e, cx) => this.playMode(cx, m.id))
          .child(svg(icon(m.id)).size(14)).child(m.label);
      }));

    return v_flex().flex_none().px(12).pt(12).pb(12).gap(10).border_b(1).border_color(t.border)
      .child(h_flex().id("sp-mood").min_w(0).p(4).gap(10).items_center().rounded(10).cursor_pointer()
        .border_1().border_color(this.picking ? t.accent : "#00000000").when(!mood, (el) => el.border_dashed().border_color(t.border))
        .hover((s) => s.bg(t.hover))
        .tooltip("Pick the mood")
        .on_click((_e, cx) => { this.picking = !this.picking; this.creating = false; cx.notify(); })
        .child(div().size(40).flex_none().flex().items_center().justify_center().rounded(8).bg(`${t.accent}26`)
          .child(svg(icon("playlist")).size(20).text_color(t.accent)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).items_center().min_w(0)
            .child(div().min_w(0).truncate().text_size(15).font_semibold().child(mood?.name ?? (this.moods ? "Pick a mood" : "Loading…")))
            .child(svg(icon("chevron")).size(12).flex_none().text_color(t.dim)))
          .child(div().truncate().text_size(11.5).text_color(t.dim)
            .child(count != null ? [`${count} songs`, tracks && length ? hours(length) : null].filter(Boolean).join(" · ") : "Mood"))))
      .when(Boolean(mood) && !this.picking, (el) => el.child(modes));
  }

  // Suggestions: a few songs that fit the mood and aren't in it (Claude's
  // picks, or by its own artists without Claude), and the mood's artists, to
  // list more of their songs. Also called while
  // drawing, like load.
  loadSuggestions(cx) {
    const mood = this.mood();
    if (!mood || this.suggesting) return;
    this.suggesting = true;
    this.suggestFor = mood.id;
    cx.spawn(async (cx) => {
      const out = await this.helper(["suggest", mood.id, "3"], 90000);
      this.suggesting = false;
      if (mood.id !== this.moodId()) return;
      if (out.error) this.error = out.error; else this.suggestions = out;
      cx.notify();
    });
  }

  suggestionsCard(t) {
    const mood = this.mood();
    const tracks = mood && this.tracksFor === mood.id ? this.tracks : null;
    const kept = tracks?.filter((tr) => !this.removed.has(tr.uri)) ?? [];
    const counts = new Map();
    for (const tr of kept) { const a = firstArtist(tr.artists); counts.set(a, (counts.get(a) ?? 0) + 1); }
    const artists = [...new Set([firstArtist(this.now?.artist), ...[...counts].sort((a, b) => b[1] - a[1]).map(([a]) => a)])]
      .filter(Boolean).slice(0, 5);
    const list = this.suggestFor === mood?.id ? this.suggestions ?? [] : [];

    return v_flex().flex_none().mx(12).mt(12).p(10).gap(8).rounded(12).bg(t.raised)
      .child(h_flex().gap(8).items_center()
        .child(svg(icon("discover")).size(14).flex_none().text_color(t.ansi2))
        .child(div().flex_1().text_size(12.5).font_semibold().child("Suggestions"))
        .child(div().id("sp-suggest-more").h(24).px(8).flex().items_center().gap(5).rounded(12).cursor_pointer()
          .text_size(11.5).font_medium().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Other songs")
          .on_click((_e, cx) => { this.loadSuggestions(cx); cx.notify(); })
          .child(svg(icon("refresh")).size(12)).child(this.suggesting ? "Finding…" : "New")))
      .when(!list.length, (el) => el.child(div().px(2).text_size(12).text_color(t.dim)
        .child(this.suggesting ? "Finding songs…" : tracks?.length === 0 ? "Add a few songs first" : "—")))
      .children(list.map((tr, i) => this.trackRow(t, tr, "suggest", i)))
      .when(artists.length > 0, (el) => el.child(h_flex().pt(2).gap(6).items_center().flex_wrap()
        .child(div().text_size(11).font_medium().text_color(t.dim).mr(2).child("More by"))
        .children(artists.map((a, i) => {
          const on = this.searched === a;
          return div().id(`sp-seed-${i}`).h(24).px(10).flex().items_center().rounded(12).cursor_pointer()
            .text_size(11.5).font_medium().bg(on ? `${t.accent}26` : t.background).text_color(on ? t.accent : t.foreground)
            .hover((s) => s.bg(on ? `${t.accent}33` : t.hover))
            .tooltip(`Songs by ${a}`)
            .on_click((_e, cx) => this.seek(cx, a)).child(a);
        }))));
  }

  // The moods to pick from, under the folders they have in Spotify, and a
  // slot for a new one. A folder opens when it holds the mood or what plays.
  moodPicker(t, button) {
    const mood = this.mood();
    const playing = (p) => p.uri === this.now?.context;
    const row = (p, nested) => h_flex().id(`sp-mood-${p.id}`).flex_none().h(40).pl(nested ? 34 : 10).pr(10).gap(10).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.pickMood(cx, p.id))
      .child(svg(icon("playlist")).size(16).flex_none().text_color(p.id === mood?.id ? t.accent : t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_medium().text_color(p.id === mood?.id ? t.accent : t.foreground).child(p.name))
      .when(playing(p), (el) => el.child(div().flex_none().text_size(11.5).font_medium().text_color(t.ansi2).child("Playing")))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(p.tracks != null ? String(p.tracks) : ""));

    // Runs of moods in one folder, in the library's order.
    const groups = [];
    for (const p of this.moods ?? []) {
      const folder = p.folder ?? "";
      if (groups.at(-1)?.folder === folder) groups.at(-1).moods.push(p);
      else groups.push({ folder, moods: [p] });
    }
    const rows = groups.flatMap((g, i) => {
      if (!g.folder) return g.moods.map((p) => row(p, false));
      const holds = g.moods.some((p) => p.id === mood?.id || playing(p));
      const open = this.openFolders[g.folder] ?? holds;
      const header = h_flex().id(`sp-folder-${i}`).flex_none().h(40).px(10).gap(10).items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.openFolders[g.folder] = !open; cx.notify(); })
        .child(svg(icon(open ? "folder-open" : "folder")).size(16).flex_none().text_color(holds ? t.accent : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(g.folder))
        .when(!open && g.moods.some(playing), (el) => el.child(div().flex_none().text_size(11.5).font_medium().text_color(t.ansi2).child("Playing")))
        .child(div().flex_none().h(20).min_w(24).px(7).flex().items_center().justify_center().rounded(10).bg(t.raised)
          .text_size(11).font_medium().text_color(t.muted).child(String(g.moods.length)));
      return open ? [header, ...g.moods.map((p) => row(p, true))] : [header];
    });

    const slot = this.creating
      ? h_flex().flex_none().h(40).px(4).gap(8).items_center()
        .child(div().flex_1().min_w(0).child(Input.new(this.newMood)))
        .child(button("sp-create", this.busy === "create" ? "Making…" : "Make", (cx) => this.createMood(cx), { primary: true, size: 30 }))
      : h_flex().id("sp-new-mood").flex_none().h(40).mb(6).px(10).gap(10).items_center().rounded(6).cursor_pointer()
        .border_1().border_dashed().border_color(t.border).text_color(t.muted).hover((s) => s.text_color(t.foreground).border_color(t.accent))
        .on_click((_e, cx) => { this.creating = true; this.newMood.focus(); cx.notify(); })
        .child(svg(icon("plus")).size(14)).child(div().text_size(13).child("New mood"));

    return v_flex().id("sp-moods").flex_1().min_h(0).overflow_y_scroll().px(6).py(8).gap(1)
      .child(slot)
      .children(rows);
  }

  // Search, and the list under it: the mood's songs, or the search results.
  songs(t) {
    const mood = this.mood();
    const tracks = mood && this.tracksFor === mood.id ? this.tracks : null;
    const note = (text) => div().px(10).py(8).text_size(12).text_color(t.dim).child(text);

    const searchRow = h_flex().id("sp-search").flex_none().mx(12).mt(12).mb(6).h(34).px(10).gap(8).items_center().rounded(8)
      .bg(t.raised).border_1().border_color(this.searchFocused ? t.accent : t.border).cursor_text()
      .on_mouse_down("left", (_e, cx) => { this.query.focus(); cx.notify(); })
      .child(svg(icon("search")).size(14).flex_none().text_color(this.searchFocused ? t.foreground : t.dim))
      .child(Input.new(this.query).flex_1().min_w(0).h_full().text_size(12.8).text_color(t.foreground))
      .when(Boolean(this.searched), (el) => el.child(div().id("sp-clear").size(20).flex_none().flex().items_center().justify_center().rounded(10).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Back to the mood")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.clearSearch(cx))
        .child(svg(icon("close")).size(11))));

    let list;
    if (this.searched) {
      const results = this.results ?? [];
      list = v_flex().gap(1)
        .when(this.searching && !results.length, (el) => el.child(note("Searching…")))
        .when(!this.searching && !results.length, (el) => el.child(note("No songs")))
        .children(results.map((tr, i) => this.trackRow(t, tr, "search", i)));
    } else {
      list = v_flex().gap(1)
        .when(!tracks && Boolean(mood), (el) => el.child(note("Loading…")))
        .when(Boolean(tracks) && !tracks.length, (el) => el.child(h_flex().h(42).mx(6).px(10).gap(10).items_center().rounded(6)
          .border_1().border_dashed().border_color(t.border).text_color(t.dim)
          .child(svg(icon("search")).size(13)).child(div().text_size(12).child("Find songs to add"))))
        .children((tracks ?? []).map((tr, i) => this.trackRow(t, tr, "mood", i)));
    }

    return v_flex().flex_1().min_h(0)
      .child(searchRow)
      .child(v_flex().id("sp-list").flex_1().min_h(0).overflow_y_scroll().px(2).pb(8).child(list));
  }

  render(cx) {
    const t = theme();
    if (!this.at && !this.loading && !checking() && shown()) this.load(cx);
    if (this.at && !this.login && !this.moodsAt && !checking() && shown()) this.loadMoods(cx);
    if (this.moods && this.moodId() && this.tracksFor !== this.moodId() && !this.tracksLoading && !checking()) this.loadTracks(cx);
    if (this.moods && this.moodId() && this.suggestFor !== this.moodId() && !this.suggesting && !checking() && shown()) this.loadSuggestions(cx);

    const button = (id, child, onClick, { primary = false, size = 30, tip = null } = {}) =>
      div().id(id).h(size).min_w(size).px(typeof child === "string" ? 12 : 0).flex_none().flex().items_center().justify_center().gap(6).rounded(7).cursor_pointer()
        .text_size(12.5).font_medium()
        .bg(primary ? t.accent : t.raised).text_color(primary ? t.background : t.foreground).border_1().border_color(primary ? t.accent : t.border)
        .hover((s) => s.bg(primary ? t.accent : t.hover).opacity(primary ? 0.9 : 1))
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .on_click((_e, cx) => onClick(cx)).child(child);

    const header = h_flex().h(42).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().text_size(13).child("Spotify"))
      .child(div().flex_1())
      .when(!this.login, (el) => el.child(this.deviceChip(t)));

    const step = (k, text) => h_flex().gap(8).items_start().text_size(12).text_color(t.muted)
      .child(div().flex_none().w(14).text_color(t.dim).child(`${k}.`)).child(div().flex_1().min_w(0).child(text));

    const relogin = v_flex().p(14).gap(10)
      .child(div().text_size(13).font_medium().child("Log in to Spotify again"))
      .child(div().text_size(12).text_color(t.muted).child("Spotify needs you to agree again in your browser."))
      .child(h_flex().child(button("sp-relogin", this.busy === "login" ? "Waiting…" : "Log in again", (cx) => this.command(cx, ["login"], 200000), { primary: true })));

    const loginForm = v_flex().p(14).gap(10)
      .child(div().text_size(13).font_medium().child("Connect your Spotify"))
      .child(step(1, "Create an app in Spotify's developer dashboard (needs Premium)."))
      .child(h_flex().pl(22).child(button("sp-dashboard", "Open dashboard", () => exec("open", [DASHBOARD]), { size: 26 })))
      .child(step(2, `Redirect URI: ${REDIRECT}. API: Web API.`))
      .child(step(3, "Paste the app's Client ID and log in. Your browser asks you to agree."))
      .child(h_flex().pl(22).gap(6).items_center()
        .child(div().flex_1().min_w(0).child(Input.new(this.clientId)))
        .child(button("sp-login", this.busy === "login" ? "Waiting…" : "Log in", (cx) => {
          const id = this.clientId.value().trim();
          if (id) this.command(cx, ["login", id], 200000);
        }, { primary: true })));

    return v_flex().id("spotify").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(header)
      .when(Boolean(this.devices) && !this.login, (el) => el.child(this.deviceList(t)))
      .when(this.login, (el) => el.child(this.relogin ? relogin : loginForm))
      .when(!this.login, (el) => el.child(this.moodHead(t)))
      .when(!this.login && this.picking, (el) => el.child(this.moodPicker(t, button)))
      .when(!this.login && !this.picking, (el) => el.child(this.player(t)))
      .when(Boolean(this.error), (el) => el.child(h_flex().id("sp-error").flex_none().mx(12).mb(8).cursor_pointer()
        .tooltip("Dismiss").on_click((_e, cx) => { this.error = null; cx.notify(); })
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.blocked).child(this.error))))
      .when(!this.login && !this.picking, (el) => el.child(v_flex().flex_1().min_h(0).border_t(1).border_color(t.border)
        .child(this.suggestionsCard(t))
        .child(this.songs(t))));
  }
}
