package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"regexp"
	"strconv"
	"unicode/utf8"
)

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func decode(s string) ([]byte, error) {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || base64.StdEncoding.EncodeToString(b) != s {
		return nil, fmt.Errorf("noncanonical base64")
	}
	return b, nil
}

// The envelope grammar is narrower than JSON. In particular, decoding
// into a struct would silently allow escaped names and duplicate keys.
const ws = `[ \t\r\n]*`
const member = `"(receipt|signature)"` + ws + ":" + ws + `"([A-Za-z0-9+/=]*)"`

var envelope = regexp.MustCompile("^" + ws + `\{` + ws + member + ws + "," + ws + member + ws + `\}` + ws + "$")

func authenticate(pub ed25519.PublicKey, wrapper []byte) ([]byte, error) {
	m := envelope.FindSubmatch(wrapper)
	if m == nil || bytes.Equal(m[1], m[3]) {
		return nil, fmt.Errorf("invalid envelope")
	}
	if string(m[1]) == "signature" {
		m[2], m[4] = m[4], m[2]
	}
	receipt, err := decode(string(m[2]))
	if err != nil {
		return nil, err
	}
	sig, err := decode(string(m[4]))
	if err != nil || !ed25519.Verify(pub, receipt, sig) {
		return nil, fmt.Errorf("invalid signature")
	}
	return receipt, nil
}

func decimal(s string) (int, error) {
	if len(s) > 1 && s[0] == '0' {
		return 0, fmt.Errorf("leading zero")
	}
	n, err := strconv.ParseUint(s, 10, 53)
	if err != nil || uint64(int(n)) != n || int(n) < 0 {
		return 0, fmt.Errorf("invalid decimal")
	}
	return int(n), nil
}

// Keep the first error so a schema can be read in wire order.
type reader struct {
	rest []byte
	err  error
}

func document(b []byte, kind string) *reader {
	rest, ok := bytes.CutPrefix(b, []byte("poimo-gate/"+kind+"/1\n"))
	if !ok {
		return &reader{err: fmt.Errorf("wrong type or version")}
	}
	return &reader{rest: rest}
}

func (r *reader) field(name string) string {
	if r.err != nil {
		return ""
	}
	line, data, lf := bytes.Cut(r.rest, []byte("\n"))
	size, ok := bytes.CutPrefix(line, []byte(name+" "))
	n, err := decimal(string(size))
	switch {
	case !lf || !ok:
		r.err = fmt.Errorf("unexpected field")
	case err != nil:
		r.err = fmt.Errorf("invalid length or count")
	case n >= len(data) || data[n] != '\n':
		r.err = fmt.Errorf("wrong length")
	case !utf8.Valid(data[:n]):
		r.err = fmt.Errorf("invalid UTF-8")
	}
	if r.err != nil {
		return ""
	}
	r.rest = data[n+1:]
	return string(data[:n])
}

func (r *reader) skip(names ...string) {
	for _, name := range names {
		r.field(name)
	}
}

func (r *reader) repeat(name string, item func()) {
	n, err := decimal(r.field(name))
	if r.err != nil {
		return
	}
	if err != nil || n > len(r.rest) {
		r.err = fmt.Errorf("invalid length or count")
		return
	}
	for i := 0; i < n && r.err == nil; i++ {
		item()
	}
}

func (r *reader) finish() error {
	if r.err != nil {
		return r.err
	}
	if len(r.rest) != 0 {
		return fmt.Errorf("extra bytes")
	}
	return nil
}

type references struct{ Source, Project, Goal, Version string }

func verify(key string, want references, wrapper, goal, plan []byte, tasks [][]byte) error {
	if want.Source == "" || want.Project == "" || want.Goal == "" || want.Version == "" {
		return fmt.Errorf("empty reference")
	}
	pub, err := decode(key)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return fmt.Errorf("invalid public key")
	}
	raw, err := authenticate(pub, wrapper)
	if err != nil {
		return err
	}
	r := document(raw, "receipt")
	r.skip("gate")
	keyID := r.field("key_id")
	got := references{r.field("source"), r.field("project"), r.field("goal"), r.field("version")}
	goalHash, planHash := r.field("goal_hash"), r.field("plan_hash")
	pending := map[string]string{}
	r.repeat("tasks", func() {
		id, hash := r.field("id"), r.field("hash")
		if r.err != nil {
			return
		}
		if _, exists := pending[id]; id == "" || exists {
			r.err = fmt.Errorf("invalid task id")
			return
		}
		pending[id] = hash
	})
	r.skip("person_id", "person_name", "signed_at")
	if err := r.finish(); err != nil {
		return err
	}
	switch {
	case keyID != digest(pub):
		return fmt.Errorf("key id mismatch")
	case got.Source != want.Source:
		return fmt.Errorf("source mismatch")
	case got.Project != want.Project:
		return fmt.Errorf("project mismatch")
	case got.Goal != want.Goal:
		return fmt.Errorf("goal mismatch")
	case got.Version != want.Version:
		return fmt.Errorf("version mismatch")
	}

	g := document(goal, "goal")
	g.skip("title", "description")
	g.repeat("criteria", func() { g.skip("criterion") })
	if err := g.finish(); err != nil {
		return err
	}
	p := document(plan, "plan")
	p.skip("text")
	if err := p.finish(); err != nil {
		return err
	}
	if goalHash != digest(goal) {
		return fmt.Errorf("goal hash mismatch")
	}
	if planHash != digest(plan) {
		return fmt.Errorf("plan hash mismatch")
	}
	for _, task := range tasks {
		t := document(task, "task")
		id := t.field("id")
		t.skip("title", "description")
		t.repeat("checks", func() { t.skip("check") })
		t.skip("kind", "repository", "environment")
		if err := t.finish(); err != nil {
			return err
		}
		hash, ok := pending[id]
		if !ok {
			return fmt.Errorf("unexpected task")
		}
		if hash != digest(task) {
			return fmt.Errorf("task hash mismatch")
		}
		delete(pending, id)
	}
	if len(pending) != 0 {
		return fmt.Errorf("missing task")
	}
	return nil
}
