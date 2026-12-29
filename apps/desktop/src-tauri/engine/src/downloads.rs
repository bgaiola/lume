//! Files the technician sends and the customer accepts. They go to the Downloads folder, never on top of
//! another file, and marked as coming from outside so the system warns before running a program.
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

/// `fileSizeLimit` in packages/protocol/src/files.ts.
const SIZE_LIMIT: u64 = 1024 * 1024 * 1024;
const OPEN_LIMIT: usize = 8;
/// `safeFileName` cuts here, in UTF-16 units.
const NAME_LIMIT: usize = 160;
/// File systems count bytes, up to 255, and a number or `.parte` may follow.
const NAME_BYTES: usize = 200;
const UNFINISHED: &str = ".parte";

#[derive(Default)]
pub struct Downloads {
    /// Somewhere else than the Downloads folder, in the tests.
    folder: Option<PathBuf>,
    files: Mutex<Files>,
}
#[derive(Default)]
struct Files {
    last: u32,
    open: HashMap<u32, Incoming>,
    done: HashMap<u32, PathBuf>,
}
struct Incoming {
    file: File,
    path: PathBuf,
    name: String,
    size: u64,
    written: u64,
}

fn disk(_: io::Error) -> String {
    "Disk error".into()
}

impl Downloads {
    fn files(&self) -> MutexGuard<'_, Files> {
        self.files.lock().unwrap_or_else(PoisonError::into_inner)
    }
    fn folder(&self) -> Result<PathBuf, String> {
        let folder = self
            .folder
            .clone()
            .or_else(dirs::download_dir)
            .or_else(|| Some(dirs::home_dir()?.join("Downloads")))
            .ok_or("Disk error")?;
        fs::create_dir_all(&folder).map_err(disk)?;
        Ok(folder)
    }

    pub fn begin(&self, name: &str, size: u64) -> Result<u32, String> {
        if size > SIZE_LIMIT {
            return Err("File too large".into());
        }
        let mut files = self.files();
        if files.open.len() >= OPEN_LIMIT {
            return Err("Too many files at once".into());
        }
        let name = safe_name(name);
        let (path, file) = create(&self.folder()?, &format!("{name}{UNFINISHED}")).map_err(disk)?;
        files.last += 1;
        let token = files.last;
        files.open.insert(
            token,
            Incoming {
                file,
                path,
                name,
                size,
                written: 0,
            },
        );
        Ok(token)
    }

    pub fn write(&self, token: u32, bytes: &[u8]) -> Result<(), String> {
        let mut files = self.files();
        let incoming = files.open.get_mut(&token).ok_or("File closed")?;
        let problem = if incoming.size - incoming.written < bytes.len() as u64 {
            "File too large"
        } else if incoming.file.write_all(bytes).is_err() {
            "Disk error"
        } else {
            incoming.written += bytes.len() as u64;
            return Ok(());
        };
        drop(files);
        self.cancel(token);
        Err(problem.into())
    }

    /// Gives the file its name. Until now it was only a `.parte`.
    pub fn finish(&self, token: u32) -> Result<PathBuf, String> {
        let incoming = self.files().open.remove(&token).ok_or("File closed")?;
        let Incoming {
            file,
            path,
            name,
            size,
            written,
        } = incoming;
        let finished = if written != size {
            Err("Incomplete file".into())
        } else {
            file.sync_all().map_err(disk).and_then(|()| {
                drop(file);
                mark_as_downloaded(&path);
                settle(&path, &name).map_err(disk)
            })
        };
        match finished {
            Ok(place) => {
                self.files().done.insert(token, place.clone());
                Ok(place)
            }
            Err(why) => {
                let _ = fs::remove_file(path);
                Err(why)
            }
        }
    }

    pub fn cancel(&self, token: u32) {
        if let Some(Incoming { file, path, .. }) = self.files().open.remove(&token) {
            drop(file);
            let _ = fs::remove_file(path);
        }
    }

    /// Removes what was left half way, before closing.
    pub fn abandon(&self) {
        let tokens: Vec<_> = self.files().open.keys().copied().collect();
        tokens.into_iter().for_each(|token| self.cancel(token));
    }

    /// Where a finished file is.
    pub fn path(&self, token: u32) -> Result<PathBuf, String> {
        let path = self.files().done.get(&token).cloned();
        path.ok_or_else(|| "File closed".into())
    }

    #[cfg(any(windows, target_os = "macos"))]
    pub fn reveal(&self, token: u32) -> Result<(), String> {
        crate::system::reveal(&self.path(token)?)
    }
}

impl Drop for Downloads {
    fn drop(&mut self) {
        self.abandon();
    }
}

/// Opens a new file with that name or the first numbered one that is free.
fn create(folder: &Path, name: &str) -> io::Result<(PathBuf, File)> {
    let (stem, ending) = match name.rfind('.') {
        Some(dot) if dot > 0 => name.split_at(dot),
        _ => (name, ""),
    };
    for number in 1..1_000 {
        let path = if number == 1 {
            folder.join(name)
        } else {
            folder.join(format!("{stem} ({number}){ending}"))
        };
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            // Windows answers this when a folder has that name.
            Err(error) if error.kind() == ErrorKind::PermissionDenied && path.is_dir() => {}
            Err(error) => return Err(error),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

/// An empty file takes the name first. Renaming alone would replace whatever is there.
fn settle(path: &Path, name: &str) -> io::Result<PathBuf> {
    let (place, reserved) = create(path.parent().unwrap_or(path), name)?;
    drop(reserved);
    let mut result = fs::rename(path, &place);
    // An antivirus may still be looking at what was just written.
    let mut attempts = if cfg!(windows) { 20 } else { 0 };
    while result.is_err() && attempts > 0 {
        std::thread::sleep(std::time::Duration::from_millis(100));
        result = fs::rename(path, &place);
        attempts -= 1;
    }
    if result.is_err() {
        let _ = fs::remove_file(&place);
    }
    result.map(|()| place)
}

/// The systems that can, ask before opening a program that came from somebody else. Disks with another
/// format do not keep the mark.
fn mark_as_downloaded(path: &Path) {
    #[cfg(windows)]
    {
        let mut stream = path.as_os_str().to_owned();
        stream.push(":Zone.Identifier");
        let _ = fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(target_os = "macos")]
    crate::system::quarantine(path);
    #[cfg(target_os = "linux")]
    let _ = path;
}

/// Marks without a shape that can disguise how a name ends: `gpj.exe` read backwards, for example.
fn invisible(letter: char) -> bool {
    letter.is_control()
        || matches!(letter as u32,
            0xAD | 0x600..=0x605 | 0x61C | 0x6DD | 0x70F | 0x890..=0x891 | 0x8E2 | 0x180E
            | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x206F | 0xFEFF | 0xFFF0..=0xFFFB
            | 0x110BD | 0x110CD | 0x13430..=0x1343F | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A
            | 0xE0000..=0xE00FF | 0xE000..=0xF8FF | 0xFDD0..=0xFDEF | 0xF0000..=0x10FFFF)
        || letter as u32 & 0xFFFE == 0xFFFE
}

/// Names Windows keeps for its devices, with any ending.
fn is_device(stem: &str) -> bool {
    let stem = stem.trim_end().to_ascii_lowercase();
    if matches!(
        stem.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) {
        return true;
    }
    let number = stem.strip_prefix("com").or(stem.strip_prefix("lpt"));
    number.is_some_and(|rest| {
        let mut rest = rest.chars();
        matches!(rest.next(), Some('0'..='9' | '¹' | '²' | '³')) && rest.next().is_none()
    })
}

/// A name that can be written on any system. Follows `safeFileName` in packages/protocol/src/files.ts, and
/// tests/file-names.json keeps both in agreement.
fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let visible: String = last
        .chars()
        .filter(|letter| !invisible(*letter))
        .map(|letter| match letter {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            _ => letter,
        })
        .collect();
    let words: Vec<_> = visible.split_whitespace().collect();
    let clean = words.join(" ");
    let clean = clean.trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        return "archivo".into();
    }
    let stem = clean.split('.').next().unwrap_or_default();
    let named = if is_device(stem) {
        format!("_{clean}")
    } else {
        clean.into()
    };
    let units = |text: &str| text.encode_utf16().count();
    if units(&named) <= NAME_LIMIT && named.len() <= NAME_BYTES {
        return named;
    }
    let ending = match named.rfind('.') {
        Some(dot) if dot > 0 && units(&named[dot..]) <= 16 => &named[dot..],
        _ => "",
    };
    let mut short = String::new();
    for letter in named[..named.len() - ending.len()].chars() {
        if units(&short) + letter.len_utf16() + units(ending) > NAME_LIMIT
            || short.len() + letter.len_utf8() + ending.len() > NAME_BYTES
        {
            break;
        }
        short.push(letter);
    }
    short + ending
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of its own that disappears afterwards.
    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> (Self, Downloads) {
            let path = std::env::temp_dir().join(format!("lume-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            let downloads = Downloads::in_folder(path.join("Downloads"));
            (Self(path), downloads)
        }
        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(self.0.join("Downloads"))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            // The marks of Windows are not files, except in Wine.
            names.retain(|name| !name.contains(':'));
            names.sort();
            names
        }
    }
    impl Downloads {
        fn in_folder(folder: PathBuf) -> Self {
            Self {
                folder: Some(folder),
                files: Mutex::default(),
            }
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn receive(downloads: &Downloads, name: &str, bytes: &[u8]) -> PathBuf {
        let token = downloads.begin(name, bytes.len() as u64).unwrap();
        for piece in bytes.chunks(3) {
            downloads.write(token, piece).unwrap();
        }
        let path = downloads.finish(token).unwrap();
        assert_eq!(downloads.path(token).as_ref(), Ok(&path));
        path
    }

    #[test]
    fn never_writes_over_another_file() {
        let (folder, downloads) = Folder::new("numbers");
        let first = receive(&downloads, "informe.pdf", b"first");
        let second = receive(&downloads, "informe.pdf", b"second");
        receive(&downloads, "INFORME", b"");
        receive(&downloads, "INFORME", b"");
        fs::create_dir(folder.0.join("Downloads/carpeta")).unwrap();
        receive(&downloads, "carpeta", b"x");
        assert_eq!(
            folder.names(),
            [
                "INFORME",
                "INFORME (2)",
                "carpeta",
                "carpeta (2)",
                "informe (2).pdf",
                "informe.pdf"
            ]
        );
        assert_eq!(fs::read(first).unwrap(), b"first");
        assert_eq!(fs::read(second).unwrap(), b"second");
    }

    #[test]
    fn a_file_has_its_name_only_when_it_is_complete() {
        let (folder, downloads) = Folder::new("complete");
        let token = downloads.begin("fotos.zip", 4).unwrap();
        downloads.write(token, b"abc").unwrap();
        assert_eq!(folder.names(), ["fotos.zip.parte"]);
        assert_eq!(downloads.finish(token), Err("Incomplete file".into()));
        assert!(folder.names().is_empty());

        let token = downloads.begin("fotos.zip", 4).unwrap();
        downloads.write(token, b"abc").unwrap();
        assert_eq!(downloads.write(token, b"de"), Err("File too large".into()));
        assert_eq!(downloads.write(token, b"d"), Err("File closed".into()));
        assert!(folder.names().is_empty());

        let token = downloads.begin("fotos.zip", 4).unwrap();
        downloads.cancel(token);
        downloads.cancel(token);
        assert!(downloads.finish(token).is_err() && downloads.path(token).is_err());
        assert!(folder.names().is_empty());

        assert_eq!(
            downloads.begin("fotos.zip", SIZE_LIMIT + 1),
            Err("File too large".into())
        );
        downloads.begin("a", 1).unwrap();
        downloads.begin("a", 1).unwrap();
        assert_eq!(folder.names(), ["a (2).parte", "a.parte"]);
        drop(downloads);
        assert!(folder.names().is_empty());
    }

    #[test]
    fn a_name_cannot_leave_the_folder_nor_follow_a_link() {
        let (folder, downloads) = Folder::new("escape");
        for name in [
            "../../fuera.txt",
            "..\\..\\fuera.txt",
            "/etc/fuera.txt",
            "C:\\Windows\\fuera.txt",
        ] {
            let path = receive(&downloads, name, b"x");
            assert_eq!(path.parent(), Some(folder.0.join("Downloads").as_path()));
        }
        assert_eq!(folder.names().len(), 4);
        assert!(!folder.0.join("fuera.txt").exists());

        #[cfg(unix)]
        {
            let target = folder.0.join("objetivo");
            std::os::unix::fs::symlink(&target, folder.0.join("Downloads/enlace")).unwrap();
            receive(&downloads, "enlace", b"x");
            assert!(!target.exists());
            assert!(folder.names().contains(&"enlace (2)".into()));
        }
    }

    #[test]
    fn an_unusable_folder_is_a_disk_error() {
        let (folder, _) = Folder::new("unusable");
        fs::write(folder.0.join("ocupado"), "").unwrap();
        let downloads = Downloads::in_folder(folder.0.join("ocupado"));
        assert_eq!(downloads.begin("a", 1), Err("Disk error".into()));
    }

    #[test]
    fn names_agree_with_the_protocol() {
        let cases: Vec<(String, String)> =
            serde_json::from_str(include_str!("../tests/file-names.json")).unwrap();
        for (name, expected) in cases {
            assert_eq!(safe_name(&name), expected, "{name:?}");
        }
    }

    #[test]
    fn names_fit_in_every_disk_and_dodge_every_device() {
        // Three bytes each: 160 of them would not fit in the 255 bytes Linux and macOS allow.
        let name = safe_name(&format!("{}.pdf", "漢".repeat(300)));
        assert!(name.len() <= NAME_BYTES && name.ends_with("漢.pdf"));
        let name = safe_name(&"😀".repeat(200));
        assert!(name.len() <= NAME_BYTES && name.chars().all(|c| c == '😀'));
        for (name, expected) in [
            ("con .txt", "_con .txt"),
            ("COM¹.txt", "_COM¹.txt"),
            ("CONIN$", "_CONIN$"),
            ("console.txt", "console.txt"),
            ("com10.txt", "com10.txt"),
        ] {
            assert_eq!(safe_name(name), expected);
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_knows_the_file_came_from_outside() {
        let (folder, downloads) = Folder::new("zone");
        fs::write(folder.0.join("prueba:marca"), "x").unwrap();
        let mut names = fs::read_dir(&folder.0).unwrap();
        if names.any(|entry| entry.unwrap().file_name() == "prueba:marca") {
            eprintln!("SKIPPED: Wine does not keep the marks with the files");
            return;
        }
        let path = receive(&downloads, "programa.exe", b"MZ");
        let mark = fs::read_to_string(format!("{}:Zone.Identifier", path.display())).unwrap();
        assert!(mark.contains("ZoneId=3"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_knows_the_file_came_from_outside() {
        let (_folder, downloads) = Folder::new("quarantine");
        let path = receive(&downloads, "programa.zip", b"PK");
        let mut ask = std::process::Command::new("/usr/bin/xattr");
        let mark = ask.args(["-p", "com.apple.quarantine"]).arg(&path).output();
        let mark = String::from_utf8(mark.unwrap().stdout).unwrap();
        assert!(mark.contains(";Lume;"), "{mark:?}");
    }
}
