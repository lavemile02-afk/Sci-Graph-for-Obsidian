//! The trial of Hayagriva as the plugin's reference engine: CSL-JSON in, a
//! reference and an in-text label out, for one style and its locales.

use hayagriva::citationberg::json::Item;
use hayagriva::citationberg::{IndependentStyle, Locale, LocaleCode, LocaleFile};
use hayagriva::{BibliographyDriver, BibliographyRequest, BufWriteFormat, CitationItem, CitationRequest};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Engine {
    style: IndependentStyle,
    locales: Vec<Locale>,
}

#[derive(Serialize)]
struct Formatted {
    id: String,
    citation: String,
    reference: String,
}

fn failure(what: &str, error: impl core::fmt::Display) -> JsError {
    JsError::new(&format!("{what}: {error}"))
}

#[wasm_bindgen]
impl Engine {
    /// A style (.csl) and its locales (the XML of each locale file).
    #[wasm_bindgen(constructor)]
    pub fn new(style: &str, locales: Vec<String>) -> Result<Engine, JsError> {
        let style = IndependentStyle::from_xml(style).map_err(|e| failure("style", e))?;
        let locales = locales
            .iter()
            .map(|xml| LocaleFile::from_xml(xml).map(Locale::from).map_err(|e| failure("locale", e)))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Engine { style, locales })
    }

    /// Formats CSL-JSON items as one list, so that year letters are shared.
    /// Returns JSON: `[{ id, citation, reference }]`, in the style's order.
    pub fn format(&self, items: &str, locale: Option<String>) -> Result<String, JsError> {
        let items: Vec<Item> = serde_json::from_str(items).map_err(|e| failure("items", e))?;
        let locale = locale.map(LocaleCode);
        let mut driver: BibliographyDriver<'_, Item> = BibliographyDriver::new();
        for item in &items {
            driver.citation(CitationRequest::new(
                vec![CitationItem::with_entry(item)],
                &self.style,
                locale.clone(),
                &self.locales,
                None,
            ));
        }
        let rendered = driver.finish(BibliographyRequest::new(&self.style, locale, &self.locales));
        let mut out = Vec::new();
        let bibliography = rendered.bibliography.ok_or_else(|| JsError::new("this style has no bibliography"))?;
        let citations: Vec<String> = rendered
            .citations
            .iter()
            .map(|c| plain(&c.citation))
            .collect::<Result<_, _>>()?;
        for entry in &bibliography.items {
            let position = items.iter().position(|i| i.id().unwrap_or_default() == entry.key);
            out.push(Formatted {
                id: entry.key.clone(),
                citation: position.and_then(|p| citations.get(p).cloned()).unwrap_or_default(),
                reference: plain(&entry.content)?,
            });
        }
        serde_json::to_string(&out).map_err(|e| failure("result", e))
    }
}

fn plain(children: &hayagriva::ElemChildren) -> Result<String, JsError> {
    let mut text = String::new();
    children.write_buf(&mut text, BufWriteFormat::Plain).map_err(|e| failure("writing", e))?;
    Ok(text)
}
