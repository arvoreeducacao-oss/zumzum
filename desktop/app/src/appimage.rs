use std::path::Path;
use std::process::Command;

const FIRST_INHERITED: libc::c_uint = 3;

#[derive(Debug, PartialEq, Eq)]
enum Change {
    Keep,
    Remove,
    Replace(String),
}

fn without_the_image(value: &str, image: &Path) -> Change {
    let inside = |entry: &&str| Path::new(entry).starts_with(image);
    if !value.split(':').any(|entry| inside(&entry)) {
        return Change::Keep;
    }
    let rest: Vec<&str> = value.split(':').filter(|entry| !entry.is_empty() && !inside(entry)).collect();
    if rest.is_empty() {
        Change::Remove
    } else {
        Change::Replace(rest.join(":"))
    }
}

fn clean_environment(command: &mut Command, image: &Path) {
    for (name, value) in std::env::vars_os() {
        match value.to_str().map(|value| without_the_image(value, image)) {
            Some(Change::Remove) => command.env_remove(name),
            Some(Change::Replace(rest)) => command.env(name, rest),
            Some(Change::Keep) | None => command,
        };
    }
}

pub fn leave_the_old_one(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    if let Some(image) = std::env::var_os("APPDIR").filter(|image| !image.is_empty()) {
        clean_environment(command, Path::new(&image));
    }
    command.current_dir("/");
    unsafe {
        command.pre_exec(|| {
            libc::syscall(libc::SYS_close_range, FIRST_INHERITED, libc::c_uint::MAX, libc::CLOSE_RANGE_CLOEXEC);
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::fd::AsRawFd;

    #[test]
    fn the_new_version_does_not_look_for_files_in_the_old_one() {
        let image = Path::new("/tmp/.mount_Aveia.abc");
        assert_eq!(without_the_image("/tmp/.mount_Aveia.abc/usr/bin/:/usr/bin:/bin", image), Change::Replace("/usr/bin:/bin".into()));
        assert_eq!(without_the_image("/tmp/.mount_Aveia.abc/usr/lib/:/tmp/.mount_Aveia.abc/lib/:", image), Change::Remove);
        assert_eq!(without_the_image("/tmp/.mount_Aveia.abc", image), Change::Remove);
        assert_eq!(without_the_image("/tmp/.mount_Aveia.abcd/usr:", image), Change::Keep);
        assert_eq!(without_the_image("pt_BR.UTF-8", image), Change::Keep);
    }

    #[test]
    fn the_new_version_does_not_keep_the_old_one_mounted() {
        let (reader, _writer) = std::io::pipe().unwrap();
        let descriptor = reader.as_raw_fd();
        assert_eq!(unsafe { libc::fcntl(descriptor, libc::F_SETFD, 0) }, 0);
        let sees_it = |command: &mut Command| command.args(["-c", &format!("test -e /proc/self/fd/{descriptor}")]).status().unwrap().success();
        assert!(sees_it(&mut Command::new("sh")));
        let mut command = Command::new("sh");
        leave_the_old_one(&mut command);
        assert!(!sees_it(&mut command));
    }
}
