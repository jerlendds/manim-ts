import { defaults } from "../../defaults.js";
export function get_tex_mob_scale_factor(
  reference_height: number,
  font_size_for_unit_height = defaults().tex.font_size_for_unit_height,
) {
  const factor = 1 / (font_size_for_unit_height * reference_height);
  if (!(
    reference_height > 0 &&
    font_size_for_unit_height > 0 &&
    Number.isFinite(factor) &&
    factor > 0
  ))
    throw new RangeError("Invalid TeX calibration");
  return factor;
}
export function get_text_mob_scale_factor(
  reference_height: number,
  font_size_for_unit_height = defaults().text.font_size_for_unit_height,
) {
  const factor = 48 / (font_size_for_unit_height * reference_height);
  if (!(
    reference_height > 0 &&
    font_size_for_unit_height > 0 &&
    Number.isFinite(factor) &&
    factor > 0
  ))
    throw new RangeError("Invalid text calibration");
  return factor;
}
