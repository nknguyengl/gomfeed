package main

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestEventLines(t *testing.T) {
	var buf bytes.Buffer
	out := newEmitter(&buf)
	out.emit(event{Event: "hello", Protocol: protocol, App: "0.2.0", Tailscale: "v1.106.4"})
	out.emit(event{Event: "state", State: "Running"})
	want := `{"event":"hello","protocol":1,"app":"0.2.0","tailscale":"v1.106.4"}` + "\n" +
		`{"event":"state","state":"Running"}` + "\n"
	if buf.String() != want {
		t.Fatalf("got %q", buf.String())
	}
	var ev map[string]any
	if err := json.Unmarshal(bytes.Split(buf.Bytes(), []byte("\n"))[1], &ev); err != nil || len(ev) != 2 {
		t.Fatalf("unset fields must be left out: %v %v", ev, err)
	}
}

func TestStopsWhenStdinCloses(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := os.Stdin
	os.Stdin = r
	defer func() { os.Stdin = saved }()

	ctx, cancel := stopContext()
	defer cancel()
	select {
	case <-ctx.Done():
		t.Fatal("stopped before stdin closed")
	case <-time.After(50 * time.Millisecond):
	}
	w.Close()
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("did not stop when stdin closed")
	}
}
