package main

import (
	"slices"
	"testing"
)

func TestArgv(t *testing.T) {
	run := []string{"x", "create", "--name={name}", "--description={description}", "{tracks...}", "{n}"}
	got := argv(run, map[string]any{"name": "Night drive", "tracks": []any{"a", "b c"}, "n": float64(5)})
	want := []string{"x", "create", "--name=Night drive", "a", "b c", "5"}
	if !slices.Equal(got, want) {
		t.Fatalf("argv = %q, want %q", got, want)
	}
	got = argv(run, map[string]any{})
	want = []string{"x", "create"}
	if !slices.Equal(got, want) {
		t.Fatalf("argv with no arguments = %q, want %q", got, want)
	}
}
