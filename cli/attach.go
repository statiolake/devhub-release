package main

import (
	"encoding/base64"
	"fmt"
	"os"
)

// What one `--tell` may carry: a file, and all of them. The app checks the
// same (`main/orchestrator/attachments.ts`); these keep a request it would
// refuse from being read and sent at all.
const (
	MaxAttachment      = 10 << 20
	MaxAttachmentTotal = 25 << 20
)

// ReadAttachments reads the files an answer asked for (`--attach`), on this
// machine: each a regular file, within the limits, base64 by its path. The
// app names them by the absolute path it made of the words where they were
// typed, so they are read as named.
func ReadAttachments(paths []string) (map[string]string, error) {
	files := make(map[string]string, len(paths))
	total := int64(0)
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return nil, fmt.Errorf("%s がありません。パスを確かめてください", path)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("%s はファイルではありません。ファイルを付けてください", path)
		}
		if info.Size() > MaxAttachment {
			return nil, fmt.Errorf("%s は %.1f MB あります。1 ファイル %d MB までにしてください", path, float64(info.Size())/(1<<20), MaxAttachment>>20)
		}
		total += info.Size()
		if total > MaxAttachmentTotal {
			return nil, fmt.Errorf("ファイルの合計が %d MB を超えています。1 回のコマンドで送れるのはそこまでです。分けて送ってください", MaxAttachmentTotal>>20)
		}
		bytes, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("%s を読めませんでした: %v", path, err)
		}
		files[path] = base64.StdEncoding.EncodeToString(bytes)
	}
	return files, nil
}
