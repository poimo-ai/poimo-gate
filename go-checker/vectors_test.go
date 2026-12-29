package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"testing"
)

type inputs struct {
	references
	Key, Receipt, GoalFile, PlanFile string
	Tasks                            []string
}

func TestVectors(t *testing.T) {
	root := os.DirFS("../vectors")
	seen := map[string]bool{}
	read := func(name string) []byte {
		t.Helper()
		b, err := fs.ReadFile(root, name)
		if err != nil {
			t.Fatal(err)
		}
		seen[name] = true
		return b
	}
	var manifest struct {
		Defaults inputs
		Cases    []json.RawMessage
	}
	decoder := json.NewDecoder(bytes.NewReader(read("cases.json")))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&manifest); err != nil {
		t.Fatal(err)
	}
	if len(manifest.Cases) == 0 {
		t.Fatal("empty manifest")
	}
	for i, raw := range manifest.Cases {
		var c struct {
			inputs
			Name, Result string
		}
		c.inputs = manifest.Defaults
		// Unmarshal reuses slice storage. Keep the defaults intact.
		c.Tasks = append([]string(nil), c.Tasks...)
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&c); err != nil {
			t.Fatal(err)
		}
		key := string(bytes.TrimSuffix(read(c.Key), []byte("\n")))
		wrapper, goal, plan := read(c.Receipt), read(c.GoalFile), read(c.PlanFile)
		var tasks [][]byte
		for _, name := range c.Tasks {
			tasks = append(tasks, read(name))
		}
		got := "valid"
		if err := verify(key, c.references, wrapper, goal, plan, tasks); err != nil {
			got = err.Error()
		}
		t.Logf("%d %s: %s", i+1, c.Name, got)
		if got != c.Result {
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Result)
		}
	}

	checkRequest(t, manifest.Defaults, read)

	err := fs.WalkDir(root, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && !seen[path] {
			return fmt.Errorf("unused vector %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// The unsigned request is a companion fixture outside the envelope.
func checkRequest(t *testing.T, d inputs, read func(string) []byte) {
	t.Helper()
	r := document(read("request"), "signing-request")
	r.skip("gate")
	refs := references{r.field("source"), r.field("project"), r.field("goal"), r.field("version")}
	if refs != d.references || r.field("goal_hash") != digest(read(d.GoalFile)) || r.field("plan_hash") != digest(read(d.PlanFile)) {
		t.Fatal("request differs from defaults")
	}
	pending := map[string]string{}
	for _, name := range d.Tasks {
		task := read(name)
		pending[document(task, "task").field("id")] = digest(task)
	}
	r.repeat("tasks", func() {
		id, hash := r.field("id"), r.field("hash")
		if hash == "" || pending[id] != hash {
			t.Fatal("request task mismatch")
		}
		delete(pending, id)
	})
	r.skip("person_id", "nonce", "expires_at")
	if err := r.finish(); err != nil {
		t.Fatal(err)
	}
	if len(pending) > 0 {
		t.Fatal("incomplete request")
	}
}
