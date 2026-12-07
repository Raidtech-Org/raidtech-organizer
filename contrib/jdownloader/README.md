# JDownloader → Raidtech Organizer

Two [Event Scripter](https://support.jdownloader.org/) scripts that hand JDownloader's finished
downloads to Raidtech: JDownloader downloads and extracts in one folder, and moves what is finished to
another, which Raidtech watches. Raidtech then never sees a file still being written (a download, or
an archive being extracted), which is what a watched folder requires.

```
/media/telechargements/en-cours/   JDownloader downloads and extracts here (its download folder)
/media/telechargements/termines/   the scripts move finished files here: Raidtech watches it
/media/Films, /media/Series, …     Raidtech's libraries
```

All of them on **one dataset**, so every move is a rename (see [Hardlinks](../../docs/0-installation.md#hardlinks)).

## What the scripts do

| Script                          | Trigger                     | Moves                                                                                  |
| ------------------------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| `raidtech-package-finished.js`  | Package finished            | the package's finished files that are **not** archive parts (a video, its subtitles)   |
| `raidtech-archive-extracted.js` | Archive extraction finished | what **this** archive gave, keeping its folders (`Subs/`), once its extraction is over |

Both move into `termines/<package name>/`, never over a file already there (JDownloader's move would
replace it; the script checks first and logs it instead). Archive parts stay in `en-cours`: let
JDownloader delete them after a successful extraction (Settings › Archive Extractor).

Then they remove the empty folders left in `en-cours` (`INCOMING`, at the top of both; never
`en-cours` itself): at once a folder they just emptied, after 10 minutes of quiet (`QUIET_MS`) any
other, such as a package folder whose archive JDownloader deleted after extracting it. A folder
JDownloader has just made for a download about to start is left alone. They only remove empty
folders: Java's `delete()` refuses a folder that holds anything.

They read only what JDownloader's sandbox gives (checked in its source,
`org/jdownloader/extensions/eventscripter/sandboxobjects`): `package.getDownloadLinks()`,
`link.isFinished()`, `link.isPartOfAnArchive()`, `link.getDownloadPath()`, `archive.getExtractedFilePaths()`,
`archive.getExtractToFolder()`, `getPath(…).exists()`, `.moveTo(folder)`, `.isDirectory()`,
`.getChildren()`, `.getModifiedDate()` and `.delete()`, plus `disablePermissionChecks()` from
`ScriptEnvironment`.

## Setting it up

1. **JDownloader's container** sees the downloads folder whole, for example
   `/mnt/<pool>/media/telechargements:/output`. In JDownloader: **Settings › General › Download Folder**
   `/output/en-cours`, and keep "create a subfolder per package".
2. **Settings › Extension Modules › Event Scripter**: enable it, then add two scripts, one per file of
   this folder, with the trigger above. If the watched folder is not `/output/termines`, change `DONE`
   at the top of both. Both start with `disablePermissionChecks()`: otherwise JDownloader asks to
   allow each kind of file access, and asks again after a restart that came before it saved the
   answer, while the script waits for that click.
3. **Raidtech**: a downloads folder on `/media/telechargements/termines`, **watched**, mode **move**, and
   "Transfer what is identified with confidence" on. Its container mounts the whole dataset as one
   volume (`/mnt/<pool>/media:/media`).

## Checking the scripts

`node --test contrib/jdownloader/` runs both scripts as they are, on real files, with stand-ins for
JDownloader's objects. It does not replace a first try in JDownloader itself: the Event Scripter's
"Test Run" and its log (`Raidtech: moved …`) show what a script did.
