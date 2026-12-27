# explain-before-yes

**Know what Claude is about to delete before you click yes.**

Claude Code sometimes asks permission to run something like this:

```
rm -rf photos/old
```

If you aren't a programmer, that's hard to judge. With this plugin, you also see:

> This deletes the folder "old" and everything in it: 214 files (1.3 GB).
> They won't go to the Recycle Bin or Trash, so you can't get them back from there.

The numbers are real. The plugin looks at your files and counts them before anything happens.

## What it explains

- **Deleting files and folders:** how many, how big, and whether they're outside your project
- **Throwing away unsaved work in Git:** which files would lose their changes

If it can't work out what a command will delete, it says so instead of guessing.

## Install

You need [Claude Code](https://code.claude.com) and [Node.js](https://nodejs.org) 18 or newer.

Open a terminal and run these two lines, one at a time:

```
claude plugin marketplace add yukl1mber/explain-before-yes
claude plugin install explain-before-yes@explain-before-yes
```

Then restart Claude Code. To remove it later:

```
claude plugin uninstall explain-before-yes@explain-before-yes
```

## Good to know

- **No message doesn't mean a command is safe.** It only knows common ways of deleting files and discarding Git changes. It can't see what happens inside other programs or scripts.
- **It explains; it doesn't block.** You always decide.
- **You'll be asked more often.** It asks about every deletion it spots, even if you've told Claude it may run commands freely. If you've turned permission prompts off completely, it shows a note and doesn't stop.
- **It's new.** So far it has only been tested on Windows. It's written to work on Mac and Linux too, but nobody has checked yet.
- **It's private.** Everything runs on your computer. It sends nothing over the internet and doesn't use AI.

## Help make it better

Was a message confusing? That's a bug. Open an issue with the message and what you didn't understand. You don't need to know how to code.

For developers: there are no dependencies. Run the tests with `npm test`.

## License

[MIT](LICENSE)
