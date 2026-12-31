use std::cell::RefCell;
use std::collections::HashMap;

const PHOTO_MAX_BYTES: usize = 2 * 1024 * 1024;
const PHOTO_PIXELS: u32 = 96;
const PHOTOS_KEPT: usize = 400;
const REDRAW_PAUSE: std::time::Duration = std::time::Duration::from_millis(250);

enum Slot {
    Waiting,
    Ready(slint::Image),
    Missing,
}

thread_local! {
    static PHOTOS: RefCell<HashMap<String, Slot>> = RefCell::new(HashMap::new());
    static REDRAW: RefCell<Option<slint::Timer>> = const { RefCell::new(None) };
}

pub fn picture(url: Option<&str>) -> slint::Image {
    let Some(url) = url.filter(|url| url.starts_with("https://")) else { return slint::Image::default() };
    PHOTOS.with(|photos| {
        let mut photos = photos.borrow_mut();
        match photos.get(url) {
            Some(Slot::Ready(image)) => image.clone(),
            Some(_) => slint::Image::default(),
            None => {
                if photos.len() >= PHOTOS_KEPT {
                    photos.retain(|_, slot| matches!(slot, Slot::Ready(_)));
                }
                photos.insert(url.to_string(), Slot::Waiting);
                fetch(url.to_string());
                slint::Image::default()
            }
        }
    })
}

fn fetch(url: String) {
    crate::spawn(async move {
        let fetched = async {
            let response = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build()?.get(&url).send().await?.error_for_status()?;
            let bytes = response.bytes().await?;
            anyhow::ensure!(bytes.len() <= PHOTO_MAX_BYTES, "photo too large");
            Ok::<_, anyhow::Error>(image::load_from_memory(&bytes)?.thumbnail(PHOTO_PIXELS, PHOTO_PIXELS).into_rgba8())
        }
        .await;
        crate::on_ui(move |ui| {
            let slot = match fetched {
                Ok(photo) => Slot::Ready(slint::Image::from_rgba8(slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(photo.as_raw(), photo.width(), photo.height()))),
                Err(error) => {
                    log::warn!("participant photo: {error:#}");
                    Slot::Missing
                }
            };
            let arrived = matches!(slot, Slot::Ready(_));
            PHOTOS.with(|photos| photos.borrow_mut().insert(url, slot));
            if arrived {
                redraw_soon(ui.clone());
            }
        });
    });
}

fn redraw_soon(ui: std::rc::Rc<crate::Ui>) {
    REDRAW.with(|slot| {
        if slot.borrow().as_ref().is_some_and(|timer| timer.running()) {
            return;
        }
        let timer = slint::Timer::default();
        let target = std::rc::Rc::downgrade(&ui);
        timer.start(slint::TimerMode::SingleShot, REDRAW_PAUSE, move || {
            if let Some(ui) = target.upgrade() {
                ui.photos_arrived();
            }
        });
        *slot.borrow_mut() = Some(timer);
    });
}
