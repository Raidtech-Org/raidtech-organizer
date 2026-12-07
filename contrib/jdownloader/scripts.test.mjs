// Runs the two Event Scripter scripts as they are, on real files, with stand-ins for what
// JDownloader gives a script (`package`, `archive`, `getPath`, `log`), shaped after its
// sandbox objects (FilePackageSandBox, DownloadLinkSandBox, ArchiveSandbox, FilePathSandbox).
// `node --test contrib/jdownloader/`
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

const here = dirname(new URL(import.meta.url).pathname);
const script = (name) => readFileSync(join(here, name), 'utf8');

let root;
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A folder with these files (relative path → content), as JDownloader left them. */
function downloads(files) {
  root = mkdtempSync(join(tmpdir(), 'raidtech-jd-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

/**
 * FilePathSandbox: `moveTo(folder)` keeps the name and creates the folder, as Java's does;
 * `delete()` removes a folder only when it is empty, as Java's `File.delete()`.
 */
const getPath = (path) => ({
  getPath: () => path,
  getName: () => basename(path),
  exists: () => existsSync(path),
  isDirectory: () => existsSync(path) && statSync(path).isDirectory(),
  getChildren: () =>
    existsSync(path) ? readdirSync(path).map((name) => getPath(join(path, name))) : [],
  getModifiedDate: () => statSync(path).mtimeMs,
  delete() {
    try {
      rmdirSync(path);
      return true;
    } catch {
      return false;
    }
  },
  moveTo(folder) {
    mkdirSync(folder, { recursive: true });
    renameSync(path, join(folder, basename(path)));
    return true;
  },
});

/** Makes `path` look untouched for an hour. */
const quiet = (path) => {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  utimesSync(path, hourAgo, hourAgo);
};

/** Runs a script with JDownloader's variables; `DONE` and `INCOMING` point into the test folder. */
function run(name, variables) {
  const done = join(root, 'termines');
  const code = script(name)
    .replace("var DONE = '/output/termines';", `var DONE = ${JSON.stringify(done)};`)
    .replace(
      "var INCOMING = '/output/en-cours';",
      `var INCOMING = ${JSON.stringify(join(root, 'en-cours'))};`,
    );
  const logged = [];
  const names = Object.keys(variables);
  // ScriptEnvironment: until the script turns the checks off, a file access would wait for a click.
  let checks = true;
  new Function(...names, 'getPath', 'log', 'disablePermissionChecks', code)(
    ...names.map((key) => variables[key]),
    (path) => {
      if (checks) throw new Error(`JDownloader would ask to allow access to ${path}`);
      return getPath(path);
    },
    (line) => logged.push(line),
    () => {
      checks = false;
    },
  );
  return { done, logged };
}

const link = (path, { finished = true, archive = false, owner = null } = {}) => ({
  getDownloadPath: () => path,
  isFinished: () => finished,
  isPartOfAnArchive: () => archive,
  getPackage: () => owner,
});

describe('raidtech-package-finished.js', () => {
  it('moves the finished files that are not archives, in a folder named after the package', () => {
    const dir = downloads({
      'en-cours/Pkg/Dune.2021.1080p.mkv': 'video',
      'en-cours/Pkg/Dune.2021.1080p.en.srt': 'subs',
      'en-cours/Pkg/Other.part1.rar': 'rar',
      'en-cours/Pkg/Late.mkv': 'unfinished',
    });
    const pkg = join(dir, 'en-cours', 'Pkg');
    const { done } = run('raidtech-package-finished.js', {
      package: {
        getName: () => 'Dune: Part/One',
        getDownloadLinks: () => [
          link(join(pkg, 'Dune.2021.1080p.mkv')),
          link(join(pkg, 'Dune.2021.1080p.en.srt')),
          link(join(pkg, 'Other.part1.rar'), { archive: true }),
          link(join(pkg, 'Late.mkv'), { finished: false }),
        ],
      },
    });
    // The name keeps what a file system takes: `:` and `/` become `_`.
    const target = join(done, 'Dune_ Part_One');
    assert.equal(readFileSync(join(target, 'Dune.2021.1080p.mkv'), 'utf8'), 'video');
    assert.equal(readFileSync(join(target, 'Dune.2021.1080p.en.srt'), 'utf8'), 'subs');
    // The archive waits for its extraction, the unfinished file for its end.
    assert.ok(existsSync(join(pkg, 'Other.part1.rar')));
    assert.ok(existsSync(join(pkg, 'Late.mkv')));
  });

  it('never moves over a file already there', () => {
    const dir = downloads({
      'en-cours/Pkg/Dune.mkv': 'new',
      'termines/Pkg/Dune.mkv': 'old',
    });
    const { done, logged } = run('raidtech-package-finished.js', {
      package: {
        getName: () => 'Pkg',
        getDownloadLinks: () => [link(join(dir, 'en-cours', 'Pkg', 'Dune.mkv'))],
      },
    });
    assert.equal(readFileSync(join(done, 'Pkg', 'Dune.mkv'), 'utf8'), 'old');
    assert.equal(readFileSync(join(dir, 'en-cours', 'Pkg', 'Dune.mkv'), 'utf8'), 'new');
    assert.match(logged.join('\n'), /already in/);
  });

  it('removes the package folder it emptied, never the download folder itself', () => {
    const dir = downloads({ 'en-cours/Pkg/Dune.mkv': 'video' });
    run('raidtech-package-finished.js', {
      package: {
        getName: () => 'Pkg',
        getDownloadLinks: () => [link(join(dir, 'en-cours', 'Pkg', 'Dune.mkv'))],
      },
    });
    assert.ok(!existsSync(join(dir, 'en-cours', 'Pkg')));
    assert.ok(existsSync(join(dir, 'en-cours')));
  });

  it('removes the other empty folders only once they have been quiet', () => {
    const dir = downloads({ 'en-cours/Pkg/Dune.mkv': 'video', 'en-cours/Busy/Late.mkv.part': 'x' });
    mkdirSync(join(dir, 'en-cours', 'Old', 'Subs'), { recursive: true });
    mkdirSync(join(dir, 'en-cours', 'Fresh'));
    quiet(join(dir, 'en-cours', 'Old', 'Subs'));
    quiet(join(dir, 'en-cours', 'Old'));
    quiet(join(dir, 'en-cours', 'Busy'));
    run('raidtech-package-finished.js', {
      package: {
        getName: () => 'Pkg',
        getDownloadLinks: () => [link(join(dir, 'en-cours', 'Pkg', 'Dune.mkv'))],
      },
    });
    // `Old/Subs` went; `Old` changed when it did, so it waits for a later run.
    assert.ok(!existsSync(join(dir, 'en-cours', 'Old', 'Subs')));
    assert.ok(existsSync(join(dir, 'en-cours', 'Old')));
    // Just made (a download about to start), or with a file in it: left alone.
    assert.ok(existsSync(join(dir, 'en-cours', 'Fresh')));
    assert.ok(existsSync(join(dir, 'en-cours', 'Busy', 'Late.mkv.part')));
  });
});

describe('raidtech-archive-extracted.js', () => {
  it("moves only what this archive gave, keeping its folders, under its package's name", () => {
    const dir = downloads({
      'en-cours/Pkg/Movie.2020.1080p.mkv': 'video',
      'en-cours/Pkg/Subs/English.srt': 'subs',
      'en-cours/Pkg/Movie.part1.rar': 'rar',
      'en-cours/Pkg/Other.mkv': 'from another archive, still extracting',
    });
    const pkg = join(dir, 'en-cours', 'Pkg');
    const { done } = run('raidtech-archive-extracted.js', {
      archive: {
        getName: () => 'Movie',
        getExtractToFolder: () => pkg,
        getExtractedFilePaths: () => [
          getPath(join(pkg, 'Movie.2020.1080p.mkv')),
          getPath(join(pkg, 'Subs', 'English.srt')),
        ],
        getDownloadLinks: () => [
          link(join(pkg, 'Movie.part1.rar'), {
            archive: true,
            owner: { getName: () => 'Movie 2020' },
          }),
        ],
      },
    });
    const target = join(done, 'Movie 2020');
    assert.equal(readFileSync(join(target, 'Movie.2020.1080p.mkv'), 'utf8'), 'video');
    assert.equal(readFileSync(join(target, 'Subs', 'English.srt'), 'utf8'), 'subs');
    // The archive itself and another archive's file stay where they are.
    assert.ok(existsSync(join(pkg, 'Movie.part1.rar')));
    assert.ok(existsSync(join(pkg, 'Other.mkv')));
    // `Subs` was emptied by the move; the package folder still holds files.
    assert.ok(!existsSync(join(pkg, 'Subs')));
    assert.ok(existsSync(pkg));
  });

  it("takes the archive's name when its parts belong to no package", () => {
    const dir = downloads({ 'en-cours/Movie.mkv': 'video' });
    const { done } = run('raidtech-archive-extracted.js', {
      archive: {
        getName: () => 'Movie',
        getExtractToFolder: () => join(dir, 'en-cours'),
        getExtractedFilePaths: () => [getPath(join(dir, 'en-cours', 'Movie.mkv'))],
        getDownloadLinks: () => [link('x', { owner: null })],
      },
    });
    assert.equal(readFileSync(join(done, 'Movie', 'Movie.mkv'), 'utf8'), 'video');
  });
});
