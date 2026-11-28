// Raidtech Organizer, JDownloader Event Scripter: trigger "Package finished".
//
// Moves the files of a finished package that are not archives (a video downloaded as is, its
// subtitles) from JDownloader's download folder to the folder Raidtech watches, in a folder named
// after the package. Archives are left to the "Archive extraction finished" script, which moves
// what each archive gave once it is extracted: Raidtech never sees a file still being written.
//
// Set DONE to the watched folder as JDownloader sees it (inside its container: under /output).
// It must be on the same file system as the download folder, so a move is only a rename.

var DONE = '/output/termines';

/** A folder name with nothing a file system refuses. */
function safeName(name) {
  var cleaned = String(name)
    .replace(/[\/\\:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned === '' ? 'package' : cleaned;
}

/** Moves one file into `folder`, never over a file already there; true when it moved. */
function moveInto(path, folder) {
  var file = getPath(path);
  if (!file.exists()) {
    log('Raidtech: missing, not moved: ' + path);
    return false;
  }
  if (getPath(folder + '/' + file.getName()).exists()) {
    log('Raidtech: already in ' + folder + ', not moved: ' + path);
    return false;
  }
  var moved = file.moveTo(folder);
  log('Raidtech: ' + (moved ? 'moved ' : 'could not move ') + path + ' -> ' + folder);
  return moved;
}

var target = DONE + '/' + safeName(package.getName());
var links = package.getDownloadLinks();
for (var i = 0; i < links.length; i++) {
  var link = links[i];
  if (link.isFinished() && !link.isPartOfAnArchive()) {
    moveInto(link.getDownloadPath(), target);
  }
}
