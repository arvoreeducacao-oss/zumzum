use crate::ChoiceRow;
use aveia_core::audio::microphone::{pick, Microphone, Microphones, Pick};
use slint::SharedString;

const SYSTEM_DEFAULT: &str = "Padrão do sistema";

pub fn choices(listed: &Microphones, saved: Option<&Microphone>) -> (Vec<ChoiceRow>, i32) {
    let default_label = match listed.default_label.as_deref() {
        Some(label) => format!("{SYSTEM_DEFAULT} ({label})"),
        None => SYSTEM_DEFAULT.to_string(),
    };
    let mut rows = vec![ChoiceRow { id: SharedString::new(), label: default_label.into(), hint: SharedString::new() }];
    rows.extend(listed.devices.iter().map(|device| ChoiceRow { id: device.id.as_str().into(), label: device.label.as_str().into(), hint: SharedString::new() }));
    let selected = match pick(saved, &listed.devices) {
        Pick::Default => 0,
        Pick::Chosen(device) => listed.devices.iter().position(|known| known.id == device.id).map(|index| index + 1).unwrap_or(0),
        Pick::Missing(device) => {
            rows.push(ChoiceRow { id: device.id.as_str().into(), label: format!("{} (desconectado)", device.label).into(), hint: SharedString::new() });
            rows.len() - 1
        }
    };
    (rows, selected as i32)
}

pub fn choice_at(listed: &Microphones, saved: Option<&Microphone>, index: i32) -> Option<Option<Microphone>> {
    let index = usize::try_from(index).ok()?;
    if index == 0 {
        return Some(None);
    }
    match listed.devices.get(index - 1) {
        Some(device) => Some(Some(device.clone())),
        None => saved.map(|device| Some(device.clone())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mic(id: &str, label: &str) -> Microphone {
        Microphone { id: id.to_string(), label: label.to_string() }
    }

    fn listed() -> Microphones {
        Microphones { default_label: Some("Interno".to_string()), devices: vec![mic("builtin", "Interno"), mic("usb", "Headset USB")] }
    }

    #[test]
    fn the_system_default_comes_first_and_names_the_device() {
        let (rows, selected) = choices(&listed(), None);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].label, "Padrão do sistema (Interno)");
        assert_eq!(selected, 0);
        assert_eq!(choice_at(&listed(), None, 0), Some(None));
        assert_eq!(choice_at(&listed(), None, 2), Some(Some(mic("usb", "Headset USB"))));
    }

    #[test]
    fn a_disconnected_choice_stays_on_the_list() {
        let saved = mic("bt", "Fone Bluetooth");
        let (rows, selected) = choices(&listed(), Some(&saved));
        assert_eq!(rows.last().unwrap().label, "Fone Bluetooth (desconectado)");
        assert_eq!(selected, 3);
        assert_eq!(choice_at(&listed(), Some(&saved), 3), Some(Some(saved)));
        assert_eq!(choice_at(&listed(), None, -1), None);
    }
}
