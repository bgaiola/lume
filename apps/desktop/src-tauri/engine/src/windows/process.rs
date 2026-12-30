//! What the system tells about a program that is running.
use std::{ffi::c_void, mem::size_of};
use windows::{
    core::PWSTR,
    Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation},
    Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{
            GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
            TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
        },
        System::Threading::{
            OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_BASIC_INFORMATION,
            PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    },
};

/// The integrity level of what is opened as administrator.
pub(super) const ADMINISTRATOR: u32 = 0x3000;

struct Open(HANDLE);
impl Drop for Open {
    fn drop(&mut self) {
        // SAFETY: opened by whoever made this, and closed only here.
        let _ = unsafe { CloseHandle(self.0) };
    }
}
fn open(pid: u32) -> Option<Open> {
    // SAFETY: only opens it to ask.
    unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
        .ok()
        .map(Open)
}

/// The file of the program.
pub(super) fn file(pid: u32) -> Option<String> {
    let process = open(pid)?;
    let mut name = [0u16; 1024];
    let mut length = name.len() as u32;
    // SAFETY: the system writes up to `length` units and says how many there were.
    unsafe {
        let place = PWSTR(name.as_mut_ptr());
        QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, place, &mut length).ok()?;
    }
    Some(String::from_utf16_lossy(name.get(..length as usize)?))
}

/// The program that started it.
pub(super) fn parent(pid: u32) -> Option<u32> {
    let process = open(pid)?;
    let mut about = PROCESS_BASIC_INFORMATION::default();
    // SAFETY: the structure is the one this question fills in.
    let answer = unsafe {
        NtQueryInformationProcess(
            process.0,
            ProcessBasicInformation,
            (&raw mut about).cast::<c_void>(),
            size_of::<PROCESS_BASIC_INFORMATION>() as u32,
            std::ptr::null_mut(),
        )
    };
    answer
        .is_ok()
        .then_some(about.InheritedFromUniqueProcessId as u32)
}

/// How far a program can go. Nobody can send keys or clicks to one with more, and the system does not
/// say that they were lost. Nothing when it cannot be asked, which is also a kind of answer.
pub(super) fn level(pid: u32) -> Option<u32> {
    let process = open(pid)?;
    let mut token = HANDLE::default();
    // SAFETY: the label and the identifier it points to are inside `answer`, which outlives both.
    unsafe {
        OpenProcessToken(process.0, TOKEN_QUERY, &mut token).ok()?;
        let token = Open(token);
        let mut answer = [0u64; 16];
        let mut length = 0;
        GetTokenInformation(
            token.0,
            TokenIntegrityLevel,
            Some(answer.as_mut_ptr().cast()),
            size_of_val(&answer) as u32,
            &mut length,
        )
        .ok()?;
        let label = &*answer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>();
        let sid = label.Label.Sid;
        let last = u32::from(*GetSidSubAuthorityCount(sid)).checked_sub(1)?;
        Some(*GetSidSubAuthority(sid, last))
    }
}

/// The imitation of Windows used to try all this on Linux says that it is one.
#[cfg(test)]
pub(super) fn is_wine() -> bool {
    use windows::{
        core::{s, w},
        Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    };
    // SAFETY: this library is in every program and stays there.
    let library = unsafe { GetModuleHandleW(w!("ntdll.dll")) };
    library
        .is_ok_and(|library| unsafe { GetProcAddress(library, s!("wine_get_version")) }.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_this_program() {
        let own = std::process::id();
        let file = file(own).unwrap().to_lowercase();
        assert!(file.ends_with(".exe") && file.contains("lume"), "{file}");
        assert_ne!(parent(own), None);
        // Medium or more, unless the system does not have levels.
        assert!(level(own).is_none_or(|level| level >= 0x2000));
        assert_eq!(super::file(0x7FFF_FFF0), None);
    }
}
