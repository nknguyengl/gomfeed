//! The app's language and the tray's strings. The tray reads the same `ui/i18n` files as the
//! wizard, so one file per language holds every word the app shows.
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    Vi,
    En,
}

/// The language the person chose in the app: the system's, or one of the app's own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LangPref {
    Vi,
    En,
    /// Also a word this version does not know (an edited file, a newer app's language): the rest of
    /// the saved choices still read.
    #[default]
    #[serde(other)]
    System,
}

impl LangPref {
    /// The language the app shows for this choice; the system's is read now.
    pub fn resolve(self) -> Lang {
        match self {
            LangPref::System => Lang::detect(),
            LangPref::Vi => Lang::Vi,
            LangPref::En => Lang::En,
        }
    }
}

impl Lang {
    /// Every language the app has words for; the tests check each has every word.
    #[cfg(test)]
    pub const ALL: [Lang; 2] = [Lang::Vi, Lang::En];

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
    /// The words of `lang`, read from the bundled file once.
    pub fn of(lang: Lang) -> &'static Strings {
        static VI: OnceLock<Strings> = OnceLock::new();
        static EN: OnceLock<Strings> = OnceLock::new();
        let (cell, raw) = match lang {
            Lang::Vi => (&VI, include_str!("../../ui/i18n/vi.json")),
            Lang::En => (&EN, include_str!("../../ui/i18n/en.json")),
        };
        cell.get_or_init(|| {
            Self(serde_json::from_str(raw).expect("bundled strings are valid JSON"))
        })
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
        assert_eq!(Strings::of(Lang::Vi).get("tray.running"), "Đang chạy");
        assert_eq!(Strings::of(Lang::En).get("tray.running"), "Running");
        assert_eq!(Strings::of(Lang::En).get("tray.nope"), "tray.nope");
    }

    #[test]
    fn a_chosen_language_is_used_as_is() {
        assert_eq!(LangPref::Vi.resolve(), Lang::Vi);
        assert_eq!(LangPref::En.resolve(), Lang::En);
        assert_eq!(LangPref::default(), LangPref::System);
    }

    #[test]
    fn the_choice_is_saved_as_a_lowercase_word() {
        for (pref, word) in [
            (LangPref::System, "\"system\""),
            (LangPref::Vi, "\"vi\""),
            (LangPref::En, "\"en\""),
        ] {
            assert_eq!(serde_json::to_string(&pref).unwrap(), word);
            assert_eq!(serde_json::from_str::<LangPref>(word).unwrap(), pref);
        }
    }
}
