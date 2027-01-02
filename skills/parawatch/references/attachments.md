# Pictures and videos on a card

`parawatch guide attachments` prints this page for the installed version.

The human looks at the pictures before reading the body. So each picture says what it is on the picture itself, and the pictures that belong together sit together. Do not describe pictures by their place in the body ("the first picture", "left to right: now, A, B", "rows from the top"): that makes the human count, and the order changes when the panel is narrow.

## Before and after: two files

```
parawatch try -p game "Did the trail get better?" --before /abs/off.mp4 --after /abs/on.mp4
```

The card shows the two as one picture with a tab for each, and the human flips between them in the same spot, so a small difference shows. In the viewer the zoom stays put while flipping, and a video starts from its beginning. The viewer can also show them side by side or as a slider (one laid over the other, with a line to drag between them), with videos playing together and stepping by a frame.

- **Never join the two into one picture.** On a phone each half is half as wide, and the halves cannot be flipped. A caption that says one picture holds a before and an after ("before and after", "left now, right new") is refused before the card opens.
- Capture both alike: the same size, the same framing, and for videos the same start and length.
- Several pairs: give `--before` and `--after` again, in the same order, with the name of each pair: `--before "Shop=/abs/shop-1.png" --after "Shop=/abs/shop-2.png" --before "Result=/abs/result-1.png" --after "Result=/abs/result-2.png"`.
- The tabs say Before and After, or 전 and 후 on a card with a Korean title. Two names of your own work too: `--before "Trail off=/abs/off.mp4" --after "Trail on=/abs/on.mp4"`.

## A choice with its own picture

```
parawatch ask -p game "Which ending?" -o "Side tank=/abs/side.png" -o "Top box=/abs/top.png" -r 2
```

The picture carries the choice's number and name, and pointing at a choice lights its picture and dims the rest. Videos and sounds work the same way.

## Caption every other picture

`--attach "<caption>=<file>"` puts a short caption under the picture, in the panel and in the viewer. A caption is a few words in the human's words: what the picture shows, not its file name.

```
parawatch try -p game "Three bottles after the fix" --attach "Candy jar=/abs/a.png" --attach "Piggy bank=/abs/b.png"
```

A value without `=` is a plain file. A file whose own name holds `=` still works: the split is at the first `=` followed by a path.

## Sounds

Sounds (mp3, m4a, aac, wav, ogg, opus, flac) play on the card: attach the files themselves, each with a caption or as its choice's file, rather than a video made only to carry them. One is heard at a time.

```
parawatch ask -p game "Which voice calls the hero?" -o "Boxes=/abs/boxes.mp3" -o "Glass=/abs/glass.mp3"
```

## A grid of one size

`--grid <columns>` lays the pictures out in columns of one width, so the same object in several looks lines up. The panel drops columns when it is too narrow.

```
parawatch try -p game "Three bottles after the fix" --grid 3 \
  --attach "Candy jar=/abs/a.png" --attach "Piggy bank=/abs/b.png" --attach "Perfume=/abs/c.png"
```

## Attach the captures, not a sheet

Let parawatch line the pictures up instead of joining them into one sheet with an image tool: each capture as its own file with a caption, `--before` and `--after` or `--compare` for the looks of one thing, `--grid` for the lineup. The human can then open any one at full size, and nothing in a sheet needs explaining. A sheet you already have is one attachment with one caption; if it has rows and columns, write their names on the sheet itself.

## More than two looks, and more than one picture for a choice

`--compare "<a>,<b>,<c>"` makes one comparison of any attachments, for three looks of one thing for example. `--option-attach "<choice>=<attachments>"` ties more pictures to a choice. When the attachments of a comparison are tied to choices, pointing at a choice flips the comparison to its picture.

```
parawatch ask -p game "Which halo?" -o "Outline" -o "Glow" \
  --attach "Now=/abs/now.png" --attach "Outline=/abs/outline.png" --attach "Glow=/abs/glow.png" \
  --compare "Now,Outline,Glow" --option-attach "1=Outline" --option-attach "2=Glow"
```

Both name attachments by caption, by file name or by place (1, 2, ...), comma separated. An unknown name fails and lists the names there are.

## Changing them

While nobody has answered, `parawatch edit <card>` replaces them: `--before` and `--after`, or `--attach` again with every file (captions included), or only `--compare`, `--option-attach` or `--grid` to change the layout and keep the files. `--grid 0` goes back to the usual rows.

After opening a card with two or more pictures and no captions, the command prints a hint on stderr with the edit to make.

## Where the files live

Attach with absolute paths. When other machines share the log, the file must be in the shared folder (its `attachments` folder is a good place) or a folder named with `parawatch sync root` that a sync tool keeps in step; anything else is refused, since the human's other machines could not open it. Short videos are fine; the panel plays them in place.
