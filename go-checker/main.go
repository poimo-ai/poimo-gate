package main

import (
	"fmt"
	"os"
)

func main() {
	args := os.Args[1:]
	if len(args) < 8 {
		fmt.Fprintln(os.Stderr, "usage: go-checker PUBLIC_KEY SOURCE PROJECT GOAL VERSION ENVELOPE_FILE GOAL_FILE PLAN_FILE [TASK_FILE ...]")
		os.Exit(2)
	}
	var files [][]byte
	for _, name := range args[5:] {
		b, err := os.ReadFile(name)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		files = append(files, b)
	}
	if err := verify(args[0], references{args[1], args[2], args[3], args[4]}, files[0], files[1], files[2], files[3:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("valid")
}
