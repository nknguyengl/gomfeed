//! The member's language and the tray's strings. The tray reads the same `ui/i18n` files as the
//! wizard, so one file per language holds every word the app shows.
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Vi,
    En,
}

impl Lang {
    /// Vietnamese when the OS locale starts with `vi`, English otherwise.
    pub fn from_locale(locale: Option<&str>) -> Self {
        match locale {
            Some(l) if l.to_ascii_lowercase().starts_with("vi") => Lang::Vi,
            _ => Lang::En,
        }
    }

    pub fn detect() -> Self {
        Self::from_locale(sys_locale::get_locale().as_deref())
    }
}

pub struct Strings(serde_json::Value);

impl Strings {
    pub fn load(lang: Lang) -> Self {
        let raw = match lang {
            Lang::Vi => include_str!("../../ui/i18n/vi.json"),
            Lang::En => include_str!("../../ui/i18n/en.json"),
        };
        Self(serde_json::from_str(raw).expect("bundled strings are valid JSON"))
    }

    /// `section.key`; the key itself when missing, so a gap shows up instead of an empty menu item.
    pub fn get(&self, path: &str) -> String {
        path.split('.')
            .fold(&self.0, |v, k| &v[k])
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| path.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_vietnamese_only_for_vi_locales() {
        assert_eq!(Lang::from_locale(Some("vi-VN")), Lang::Vi);
        assert_eq!(Lang::from_locale(Some("VI")), Lang::Vi);
        assert_eq!(Lang::from_locale(Some("en-US")), Lang::En);
        assert_eq!(Lang::from_locale(None), Lang::En);
    }

    #[test]
    fn reads_tray_strings_in_both_languages() {
        assert_eq!(Strings::load(Lang::Vi).get("tray.running"), "Đang chạy");
        assert_eq!(Strings::load(Lang::En).get("tray.running"), "Running");
        assert_eq!(Strings::load(Lang::En).get("tray.nope"), "tray.nope");
    }
}
