//! From pixels to a JPEG a browser shows without scaling text into a blur.
use crate::desktop::{Lost, Pixels};
use fast_image_resize::{
    images::{Image, ImageRef},
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};

const LIMIT: (usize, usize) = (1920, 1200);
const QUALITY: u8 = 80;

/// Remembers the last picture, to notice when the next one is the same.
#[derive(Default)]
pub(crate) struct Easel {
    size: (usize, usize),
    pixels: Vec<u8>,
    scaled: Vec<u8>,
    resizer: Resizer,
}

impl Easel {
    pub fn clear(&mut self) {
        self.size = (0, 0);
    }
    pub fn is_blank(&self) -> bool {
        self.size == (0, 0)
    }

    /// Nothing when it is the same picture as before.
    pub fn paint(&mut self, new: Pixels) -> Result<Option<Vec<u8>>, Lost> {
        let size = (new.width, new.height);
        let row = new.width * 4;
        if new.width == 0
            || new.height == 0
            || new.stride < row
            || new.data.len() < new.stride * (new.height - 1) + row
        {
            return Err("Empty picture".into());
        }
        let mut changed = self.size != size;
        self.size = size;
        self.pixels.resize(row * new.height, 0);
        let rows = new.data.chunks(new.stride);
        for (old, new) in self.pixels.chunks_exact_mut(row).zip(rows) {
            // Comparing costs less than copying, and most rows do not change.
            if changed || old != &new[..row] {
                old.copy_from_slice(&new[..row]);
                changed = true;
            }
        }
        if !changed {
            return Ok(None);
        }
        let result = self.encode();
        if result.is_err() {
            self.clear();
        }
        result.map(Some)
    }

    fn encode(&mut self) -> Result<Vec<u8>, Lost> {
        let (width, height) = fit(self.size);
        let pixels = if (width, height) == self.size {
            &self.pixels
        } else {
            self.scaled.resize(width * height * 4, 0);
            let source = ImageRef::new(
                self.size.0 as u32,
                self.size.1 as u32,
                &self.pixels,
                PixelType::U8x4,
            )
            .map_err(|_| "Picture scaling failed")?;
            let mut target = Image::from_slice_u8(
                width as u32,
                height as u32,
                &mut self.scaled,
                PixelType::U8x4,
            )
            .map_err(|_| "Picture scaling failed")?;
            // Thin strokes of letters survive this filter better than an average.
            let options = ResizeOptions::new()
                .resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom))
                .use_alpha(false);
            self.resizer
                .resize(&source, &mut target, &options)
                .map_err(|_| "Picture scaling failed")?;
            &self.scaled
        };
        let mut jpeg = Vec::with_capacity(width * height / 4);
        let mut encoder = Encoder::new(&mut jpeg, QUALITY);
        // The browser halves the colour again for the video, so more would not reach the technician.
        encoder.set_sampling_factor(SamplingFactor::F_2_2);
        encoder
            .encode(pixels, width as u16, height as u16, ColorType::Bgra)
            .map_err(|_| "Picture encoding failed")?;
        Ok(jpeg)
    }
}

/// The largest size within the limit with the same proportions.
pub(crate) fn fit((width, height): (usize, usize)) -> (usize, usize) {
    let scale = (LIMIT.0 as f64 / width as f64).min(LIMIT.1 as f64 / height as f64);
    if scale >= 1.0 {
        return (width, height);
    }
    let side = |length: usize| ((length as f64 * scale).round() as usize).max(1);
    (side(width), side(height))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paint(easel: &mut Easel, data: &[u8], width: usize, stride: usize) -> Option<Vec<u8>> {
        easel
            .paint(Pixels {
                width,
                height: data.len() / stride,
                stride,
                data,
            })
            .unwrap()
    }
    fn decode(jpeg: &[u8]) -> (usize, usize, Vec<u8>) {
        let mut decoder = jpeg_decoder::Decoder::new(jpeg);
        let pixels = decoder.decode().unwrap();
        let info = decoder.info().unwrap();
        (info.width.into(), info.height.into(), pixels)
    }

    #[test]
    fn keeps_the_colours_and_ignores_the_padding_of_the_rows() {
        let blue_then_padding = [[250, 40, 10, 0].repeat(64), vec![255; 32]].concat();
        let jpeg = paint(
            &mut Easel::default(),
            &blue_then_padding.repeat(48),
            64,
            288,
        )
        .unwrap();
        let (width, height, pixels) = decode(&jpeg);
        assert_eq!((width, height), (64, 48));
        for pixel in pixels.chunks(3) {
            for (value, expected) in pixel.iter().zip([10, 40, 250]) {
                assert!(value.abs_diff(expected) < 6, "{pixel:?}");
            }
        }
    }

    #[test]
    fn notices_the_smallest_change_and_nothing_else() {
        let mut easel = Easel::default();
        let mut data = vec![90; 4 * 32 * 32];
        assert!(easel.is_blank());
        assert!(paint(&mut easel, &data, 32, 128).is_some());
        assert!(paint(&mut easel, &data, 32, 128).is_none());
        *data.last_mut().unwrap() = 91;
        assert!(paint(&mut easel, &data, 32, 128).is_some());
        // The same bytes with another shape are another picture.
        assert!(paint(&mut easel, &data, 64, 256).is_some());
        easel.clear();
        assert!(paint(&mut easel, &data, 64, 256).is_some());
    }

    #[test]
    fn large_monitors_shrink_without_changing_their_proportions() {
        assert_eq!(fit((1920, 1080)), (1920, 1080));
        assert_eq!(fit((1366, 768)), (1366, 768));
        assert_eq!(fit((3840, 2160)), (1920, 1080));
        assert_eq!(fit((2560, 1600)), (1920, 1200));
        assert_eq!(fit((1080, 1920)), (675, 1200));
        assert_eq!(fit((7680, 100)), (1920, 25));
        assert_eq!(fit((9999, 1)), (1920, 1));

        let half = [[0, 0, 0, 0].repeat(1300), [255, 255, 255, 0].repeat(1300)].concat();
        let jpeg = paint(&mut Easel::default(), &half.repeat(1300), 2600, 10_400).unwrap();
        let (width, height, pixels) = decode(&jpeg);
        assert_eq!((width, height), (1920, 960));
        let middle = &pixels[480 * 1920 * 3..];
        assert!(middle[3 * 900] < 10 && middle[3 * 1020] > 245);
    }

    #[test]
    fn refuses_a_picture_with_missing_rows() {
        let short = Pixels {
            width: 4,
            height: 4,
            stride: 16,
            data: &[0; 60],
        };
        assert!(Easel::default().paint(short).is_err());
    }
}
