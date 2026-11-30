// shepherdr-mcp is one MCP server (stdio) for every shepherdr module. It has
// no tools of its own: each installed Herdr mod with an mcp.json next to its
// mod.json brings its tools, and a call runs the command the tool names and
// returns what it prints. Register it once per agent, e.g.
//
//	claude mcp add --scope user shepherdr -- /path/to/shepherdr-mcp
//
// An mcp.json:
//
//	{ "tools": [ {
//	    "name": "spotify_play",
//	    "description": "Play a track, album or playlist",
//	    "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } } },
//	    "run": ["shepherdr-spotify", "play", "{query}"],
//	    "timeout": 60
//	} ] }
//
// In "run", "{x}" is replaced by the argument x, and an element that names a
// missing argument is left out. "{x...}" as a whole element expands an array
// argument into one element per item. The first element is a file in the
// mod's folder, else a command on PATH; it runs in the mod's folder.
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// versions are the MCP protocol versions this server speaks, newest first.
var versions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

type tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
	Run         []string        `json:"run"`
	Timeout     int             `json:"timeout,omitempty"`
	dir         string
}

func modsDir() string {
	dir := os.Getenv("SHEPHERDR_MODS")
	if dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".config", "herdr-app", "mods")
}

// tools reads every installed mod's mcp.json, each time it's asked, so
// installing or editing a mod needs no restart. A broken mcp.json is skipped
// and reported on stderr, which agents keep as the server's log.
func tools() []tool {
	files, _ := filepath.Glob(filepath.Join(modsDir(), "*", "mcp.json"))
	var all []tool
	for _, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			fmt.Fprintln(os.Stderr, "shepherdr-mcp:", err)
			continue
		}
		var m struct {
			Tools []tool `json:"tools"`
		}
		err = json.Unmarshal(data, &m)
		if err != nil {
			fmt.Fprintf(os.Stderr, "shepherdr-mcp: %s: %v\n", file, err)
			continue
		}
		for _, t := range m.Tools {
			if t.Name == "" || len(t.Run) == 0 {
				fmt.Fprintf(os.Stderr, "shepherdr-mcp: %s: a tool needs a name and run\n", file)
				continue
			}
			if slices.ContainsFunc(all, func(o tool) bool { return o.Name == t.Name }) {
				fmt.Fprintf(os.Stderr, "shepherdr-mcp: %s: %s is already a tool\n", file, t.Name)
				continue
			}
			if len(t.InputSchema) == 0 {
				t.InputSchema = json.RawMessage(`{"type":"object","properties":{}}`)
			}
			t.dir = filepath.Dir(file)
			all = append(all, t)
		}
	}
	return all
}

type request struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

var (
	writeMu sync.Mutex
	stdout  = bufio.NewWriter(os.Stdout)
)

func reply(id json.RawMessage, result any, rpcErr *rpcError) {
	msg := map[string]any{"jsonrpc": "2.0", "id": id}
	if rpcErr != nil {
		msg["error"] = rpcErr
	} else {
		msg["result"] = result
	}
	data, _ := json.Marshal(msg)
	writeMu.Lock()
	defer writeMu.Unlock()
	stdout.Write(data)
	stdout.WriteByte('\n')
	stdout.Flush()
}

func main() {
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 64<<20)
	var wg sync.WaitGroup
	for in.Scan() {
		line := bytes.TrimSpace(in.Bytes())
		if len(line) == 0 {
			continue
		}
		var req request
		err := json.Unmarshal(line, &req)
		if err != nil {
			reply(json.RawMessage("null"), nil, &rpcError{-32700, "parse error"})
			continue
		}
		// Notifications (no id) need no answer.
		if len(req.ID) == 0 {
			continue
		}
		// Tool calls can take a while: answer each on its own.
		wg.Add(1)
		go func() {
			defer wg.Done()
			result, rpcErr := handle(req)
			reply(req.ID, result, rpcErr)
		}()
	}
	wg.Wait()
}

func handle(req request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		json.Unmarshal(req.Params, &p)
		version := versions[0]
		if slices.Contains(versions, p.ProtocolVersion) {
			version = p.ProtocolVersion
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]string{"name": "shepherdr", "version": "0.1.0"},
			"instructions":    "Tools from the shepherdr Herdr mods. Each tool's name starts with its module (spotify_, ...).",
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		list := []map[string]any{}
		for _, t := range tools() {
			list = append(list, map[string]any{"name": t.Name, "description": t.Description, "inputSchema": t.InputSchema})
		}
		return map[string]any{"tools": list}, nil
	case "tools/call":
		var p struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		err := json.Unmarshal(req.Params, &p)
		if err != nil {
			return nil, &rpcError{-32602, "invalid params"}
		}
		all := tools()
		i := slices.IndexFunc(all, func(t tool) bool { return t.Name == p.Name })
		if i < 0 {
			return nil, &rpcError{-32602, "unknown tool " + p.Name}
		}
		text, failed := run(all[i], p.Arguments)
		return map[string]any{"content": []map[string]string{{"type": "text", "text": text}}, "isError": failed}, nil
	}
	return nil, &rpcError{-32601, "method not found: " + req.Method}
}

var (
	spread      = regexp.MustCompile(`^\{(\w+)\.\.\.\}$`)
	placeholder = regexp.MustCompile(`\{(\w+)\}`)
)

func text(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(v)
	}
	data, _ := json.Marshal(v)
	return string(data)
}

// argv fills the tool's run template with the call's arguments.
func argv(run []string, args map[string]any) []string {
	var out []string
	for _, el := range run {
		m := spread.FindStringSubmatch(el)
		if m != nil {
			switch v := args[m[1]].(type) {
			case nil:
			case []any:
				for _, item := range v {
					out = append(out, text(item))
				}
			default:
				out = append(out, text(v))
			}
			continue
		}
		missing := false
		filled := placeholder.ReplaceAllStringFunc(el, func(ph string) string {
			v, ok := args[ph[1:len(ph)-1]]
			if !ok || v == nil || v == "" {
				missing = true
				return ""
			}
			return text(v)
		})
		if !missing {
			out = append(out, filled)
		}
	}
	return out
}

// run runs a tool and returns what it printed, and whether it failed.
func run(t tool, args map[string]any) (string, bool) {
	cmd := argv(t.Run, args)
	if len(cmd) == 0 {
		return "the tool's run is empty", true
	}
	name := cmd[0]
	local := filepath.Join(t.dir, name)
	_, err := os.Stat(local)
	if !filepath.IsAbs(name) && err == nil {
		name = local
	}
	timeout := 60 * time.Second
	if t.Timeout > 0 {
		timeout = time.Duration(t.Timeout) * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	c := exec.CommandContext(ctx, name, cmd[1:]...)
	c.Dir = t.dir
	var out, errOut bytes.Buffer
	c.Stdout = &out
	c.Stderr = &errOut
	err = c.Run()
	result := strings.TrimSpace(out.String())
	if result == "" {
		result = strings.TrimSpace(errOut.String())
	}
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return fmt.Sprintf("%s took longer than %s", t.Name, timeout), true
	}
	if err != nil && result == "" {
		result = err.Error()
	}
	return result, err != nil
}
