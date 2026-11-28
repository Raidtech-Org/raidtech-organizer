// Raidtech Organizer, JDownloader Event Scripter: trigger "Archive extraction finished".
//
// Moves what one archive gave, once its extraction is over, to the folder Raidtech watches, in a
// folder named after its package. Only this archive's files move: another archive of the package
// still extracting is left alone, and moves its own files when it is done.
//
// Set DONE to the watched folder as JDownloader sees it (inside its container: under /output).
// It must be on the same file system as the extraction folder, so a move is only a rename.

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
  moveInto(path, folderFor(path, root, target));
}
