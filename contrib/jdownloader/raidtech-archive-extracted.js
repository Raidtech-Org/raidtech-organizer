// Raidtech Organizer, JDownloader Event Scripter: trigger "Archive extraction finished".
//
// Moves what one archive gave, once its extraction is over, to the folder Raidtech watches, in a
// folder named after its package. Only this archive's files move: another archive of the package
// still extracting is left alone, and moves its own files when it is done.
//
// Set DONE to the watched folder as JDownloader sees it (inside its container: under /output).
// It must be on the same file system as the extraction folder, so a move is only a rename.
// INCOMING is JDownloader's download folder: the package folders left empty in it are removed,
// never INCOMING itself.

// JDownloader asks to allow each kind of file access, and forgets the answer when it is stopped
// before saving it (a container restart): the script then waits for a click, and the downloads
// stay where they are. This script only works under DONE and INCOMING: no questions for it.
disablePermissionChecks();

var DONE = '/output/termines';
var INCOMING = '/output/en-cours';
// An empty folder this script did not empty itself is removed only once it has been quiet this
// long: one JDownloader has just made for a download about to start is left alone. The package
// folder of an archive JDownloader deletes after its extraction goes at a later run.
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

/** The package the archive came in, by its first part; the archive's own name otherwise. */
function packageName(archive) {
  var parts = archive.getDownloadLinks();
  var owner = parts && parts.length > 0 ? parts[0].getPackage() : null;
  return owner ? owner.getName() : archive.getName();
}

/**
 * The folder a file goes to: the target, plus the folders the archive put it in (a `Subs` folder
 * stays one, which Raidtech reads as the video's subtitles).
 */
function folderFor(path, root, target) {
  var parent = String(path).replace(/[\/\\][^\/\\]*$/, '');
  var base = String(root).replace(/[\/\\]+$/, '');
  if (parent === base || parent.indexOf(base + '/') !== 0) {
    return target;
  }
  return target + parent.substring(base.length);
}

var target = DONE + '/' + safeName(packageName(archive));
var root = archive.getExtractToFolder();
var extracted = archive.getExtractedFilePaths();
for (var i = 0; i < extracted.length; i++) {
  var path = extracted[i].getPath();
  if (moveInto(path, folderFor(path, root, target))) {
    clearUp(parentOf(path));
  }
}
sweep(INCOMING);
