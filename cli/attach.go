package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"os"
	"strconv"
)

// What one `--tell` may carry: a file, and all of them. The app's limits
// (testdata/known.json), kept here too so that a request it would refuse is
// not read and sent at all.
const (
	MaxAttachment      = 10 << 20
	MaxAttachmentTotal = 25 << 20
)

// megabytes says a size as the app does (model/amounts.ts, testdata/known.json).
func megabytes(bytes int64) string {
	tenths := math.Ceil(float64(bytes) / (1 << 20) * 10)
	return strconv.FormatFloat(tenths/10, 'f', -1, 64) + " MB"
}

// ReadAttachments reads the files an answer asked for (docs/devhub-cli.md,
// "Protocol"): base64, by the absolute path the app named each by.
func ReadAttachments(paths []string) (map[string]string, error) {
	files := make(map[string]string, len(paths))
	total := int64(0)
	for _, path := range paths {
		info, err := os.Stat(path)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, fmt.Errorf("%s がありません。パスを確かめてください", path)
		}
		if err != nil {
			return nil, fmt.Errorf("%s を読めませんでした: %v", path, err)
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("%s はファイルではありません。ファイルを付けてください", path)
		}
		if info.Size() > MaxAttachment {
			return nil, fmt.Errorf("%s は %s あります。1 ファイル %s までにしてください", path, megabytes(info.Size()), megabytes(MaxAttachment))
		}
		total += info.Size()
		if total > MaxAttachmentTotal {
			return nil, fmt.Errorf("ファイルの合計が %s を超えています。1 回のコマンドで送れるのはそこまでです。分けて送ってください", megabytes(MaxAttachmentTotal))
		}
		bytes, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("%s を読めませんでした: %v", path, err)
		}
		files[path] = base64.StdEncoding.EncodeToString(bytes)
	}
	return files, nil
}
