// Raidtech Organizer, JDownloader Event Scripter: trigger "Package finished".
//
// Moves the files of a finished package that are not archives (a video downloaded as is, its
// subtitles) from JDownloader's download folder to the folder Raidtech watches, in a folder named
// after the package. Archives are left to the "Archive extraction finished" script, which moves
// what each archive gave once it is extracted: Raidtech never sees a file still being written.
//
// Set DONE to the watched folder as JDownloader sees it (inside its container: under /output).
// It must be on the same file system as the download folder, so a move is only a rename.
// INCOMING is JDownloader's download folder: the package folders left empty in it are removed,
// never INCOMING itself.

// JDownloader asks to allow each kind of file access, and forgets the answer when it is stopped
// before saving it (a container restart): the script then waits for a click, and the downloads
// stay where they are. This script only works under DONE and INCOMING: no questions for it.
disablePermissionChecks();

var DONE = '/output/termines';
var INCOMING = '/output/en-cours';
// An empty folder this script did not empty itself is removed only once it has been quiet this
// long: one JDownloader has just made for a download about to start is left alone.
var QUIET_MS = 10 * 60 * 1000;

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

/** The folder `path` is in. */
function parentOf(path) {
  return String(path).replace(/[\/\\][^\/\\]*$/, '');
}

/** True for a folder strictly inside INCOMING. */
function insideIncoming(path) {
  return String(path).indexOf(String(INCOMING).replace(/[\/\\]+$/, '') + '/') === 0;
}

/** Removes `folder` when it is an empty folder inside INCOMING; true when it went. */
function removeIfEmpty(folder) {
  var dir = getPath(folder);
  if (!insideIncoming(folder) || !dir.isDirectory() || dir.getChildren().length > 0) {
    return false;
  }
  // Java's delete removes a folder only when it is empty.
  var removed = dir.delete();
  log('Raidtech: ' + (removed ? 'removed empty folder ' : 'could not remove ') + folder);
  return removed;
}

/** Removes `folder`, then its parents, while they are empty and inside INCOMING. */
function clearUp(folder) {
  while (removeIfEmpty(folder)) {
    folder = parentOf(folder);
  }
}

/** Removes the empty folders under `folder` quiet for QUIET_MS (an archive deleted after its extraction). */
function sweep(folder) {
  var children = getPath(folder).getChildren();
  for (var i = 0; i < children.length; i++) {
    var child = children[i];
    if (child.isDirectory()) {
      sweep(child.getPath());
      if (new Date().getTime() - child.getModifiedDate() > QUIET_MS) {
        removeIfEmpty(child.getPath());
      }
    }
  }
}

var target = DONE + '/' + safeName(package.getName());
var links = package.getDownloadLinks();
for (var i = 0; i < links.length; i++) {
  var link = links[i];
  if (link.isFinished() && !link.isPartOfAnArchive()) {
    if (moveInto(link.getDownloadPath(), target)) {
      clearUp(parentOf(link.getDownloadPath()));
    }
  }
}
sweep(INCOMING);
