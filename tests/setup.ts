import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Every test file starts in a store of its own, so nothing a test runs (the command line from
// source included, which leaves a note of its version) touches the store of the machine running it.
// Tests that need a fresh store per test call freshHome().
process.env.PARAWATCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "parawatch-test-"));
process.env.PARAWATCH_NOTIFY = "0";
