// Command aisw switches between AI subscription accounts by swapping the
// credential files of the official CLIs (agy, codex). See README.md.
package main

import (
	"os"

	"github.com/plufengs/aisw/internal/cli"
)

// version is set at build time: -ldflags "-X main.version=v0.1.0".
var version = "dev"

func main() { os.Exit(cli.Main(os.Args[1:], version)) }
