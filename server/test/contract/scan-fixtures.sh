#!/bin/sh
# Builds the scanner test corpus under /scanfix inside the official server's container (which has ffmpeg).
# Run with: docker exec shelf-e2e-abs sh -c "$(cat test/contract/scan-fixtures.sh)"
# Each folder exercises one metadata source or naming rule; both servers then scan copies of the same files.
set -e
rm -rf /scanfix
B=/scanfix/books
P=/scanfix/podcasts
tone() { mkdir -p "$(dirname "$2")"; ffmpeg -loglevel error -f lavfi -i "sine=frequency=$1:duration=4" -b:a 32k "$2"; }

# Folder names only: author / series / "Vol. 2 - 1999 - Title - Subtitle [ASIN] {narrator}".
tone 300 "$B/Hal Name/The Named Series/Vol. 2 - 1999 - Named Book [B00ASIN123] {Nora Reader}/01.mp3"
tone 310 "$B/Hal Name/The Named Series/1. First Named/01.mp3"
tone 320 "$B/Hal Name & Kim Co/Shared Book/01.mp3"

# OPF.
tone 330 "$B/Ann Opf/Opf Book/01.mp3"
cat > "$B/Ann Opf/Opf Book/metadata.opf" <<'XML'
<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>The Opf Title</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Opf, Ann">Ann Opf</dc:creator>
    <dc:creator opf:role="nrt">Ned Narrator</dc:creator>
    <dc:description>A description from the OPF.</dc:description>
    <dc:publisher>Opf House</dc:publisher>
    <dc:date>2004-05-06</dc:date>
    <dc:language>en</dc:language>
    <dc:identifier opf:scheme="ISBN">9780000000001</dc:identifier>
    <dc:identifier opf:scheme="ASIN">B0OPFASIN1</dc:identifier>
    <dc:subject>Mystery</dc:subject>
    <dc:subject>Thriller</dc:subject>
    <meta name="calibre:series" content="Opf Series"/>
    <meta name="calibre:series_index" content="3"/>
  </metadata>
</package>
XML

# NFO.
tone 340 "$B/Ben Nfo/Nfo Book/01.mp3"
cat > "$B/Ben Nfo/Nfo Book/book.nfo" <<'NFO'
General Information
===================
 Title:                  The Nfo Title
 Author:                 Ben Nfo
 Read By:                Nia Voice
 Copyright:              2011
 Genre:                  Science Fiction
 Publisher:              Nfo Press
 Series Name:            Nfo Series
 Position in Series:     1

Book Description
================
A description from the NFO.
NFO

# metadata.json (absMetadata) and desc.txt/reader.txt (txtFiles).
tone 350 "$B/Cara Json/Json Book/01.mp3"
cat > "$B/Cara Json/Json Book/metadata.json" <<'JSON'
{
  "tags": ["kept"],
  "chapters": [],
  "title": "The Json Title",
  "subtitle": "A Json Subtitle",
  "authors": ["Cara Json", "Second Json"],
  "narrators": ["Jay Speaker"],
  "series": ["Json Series #2"],
  "genres": ["Drama"],
  "publishedYear": "2020",
  "publishedDate": null,
  "publisher": "Json Co",
  "description": "A description from metadata.json.",
  "isbn": null,
  "asin": null,
  "language": "en",
  "explicit": true,
  "abridged": false
}
JSON
tone 360 "$B/Dan Txt/Txt Book/01.mp3"
printf 'A description from desc.txt.\n' > "$B/Dan Txt/Txt Book/desc.txt"
printf 'Rae Reader\n' > "$B/Dan Txt/Txt Book/reader.txt"

# Audio tags with an embedded cover.
mkdir -p "$B/Eve Tags/Tagged Book"
ffmpeg -loglevel error -f lavfi -i color=c=red:s=64x64 -frames:v 1 /tmp/scanfix-cover.png
ffmpeg -loglevel error -f lavfi -i "sine=frequency=370:duration=4" -i /tmp/scanfix-cover.png -map 0 -map 1 -b:a 32k -c:v copy -id3v2_version 3 \
  -metadata title="Tagged Track" -metadata album="The Tagged Title" -metadata artist="Eve Tags" -metadata album_artist="Eve Tags" \
  -metadata genre="Horror" -metadata composer="Tom Narrator" -metadata date="2015" -metadata publisher="Tag Pub" \
  -metadata comment="A description from tags." -metadata track="1" \
  -metadata:s:v title="Album cover" -metadata:s:v comment="Cover (front)" -disposition:v attached_pic "$B/Eve Tags/Tagged Book/01.mp3"
rm -f /tmp/scanfix-cover.png

# A cover image file, multi-disc folders, a single m4b with chapters.
tone 380 "$B/Fay Cover/Cover Book/01.mp3"
ffmpeg -loglevel error -f lavfi -i color=c=blue:s=64x64 -frames:v 1 "$B/Fay Cover/Cover Book/cover.jpg"
tone 390 "$B/Gus Discs/Disc Book/CD1/01.mp3"
tone 400 "$B/Gus Discs/Disc Book/CD1/02.mp3"
tone 410 "$B/Gus Discs/Disc Book/CD2/01.mp3"
mkdir -p "$B/Jo Chapters/Chapter Book"
printf ';FFMETADATA1\ntitle=Chapter Book\nartist=Jo Chapters\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=3000\ntitle=Opening\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=3000\nEND=6000\ntitle=Closing\n' > /tmp/scanfix-ch.txt
ffmpeg -loglevel error -f lavfi -i "sine=frequency=420:duration=6" -i /tmp/scanfix-ch.txt -map 0 -map_metadata 1 -map_chapters 1 -c:a aac -b:a 32k -f mp4 "$B/Jo Chapters/Chapter Book/Chapter Book.m4b"
rm -f /tmp/scanfix-ch.txt

# Ignored folder, an audio file in the library root, an ebook beside audio, a folder with only an ebook.
tone 430 "$B/Ivy Ignore/Ignored Book/01.mp3"
touch "$B/Ivy Ignore/Ignored Book/.ignore"
tone 440 "$B/Root File.mp3"
tone 450 "$B/Lu Mixed/Mixed Book/01.mp3"
printf '%%PDF-1.1\n%%\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' > "$B/Lu Mixed/Mixed Book/Mixed Book.pdf"
mkdir -p "$B/Mo Ebook/Only Ebook"
cp "$B/Lu Mixed/Mixed Book/Mixed Book.pdf" "$B/Mo Ebook/Only Ebook/Only Ebook.pdf"

# Podcast: tagged episodes and a cover.
mkdir -p "$P/Fix Pod"
for n in 1 2; do
  ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((500+n*10)):duration=4" -b:a 32k -metadata title="Fix Episode $n" -metadata album="Fix Pod" \
    -metadata artist="Pod Host" -metadata genre="Podcast" -metadata date="2021-0$n-15" -metadata comment="Episode $n notes." -metadata track="$n" "$P/Fix Pod/Episode $n.mp3"
done
ffmpeg -loglevel error -f lavfi -i color=c=green:s=64x64 -frames:v 1 "$P/Fix Pod/cover.jpg"
mkdir -p "$P/Empty Pod"
printf 'nothing to play\n' > "$P/Empty Pod/notes.txt"
echo done
