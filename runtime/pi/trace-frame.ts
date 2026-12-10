/**
 * Frames the /traces view as an opaque panel: a rounded border, every inner line padded
 * to the full inner width, and the body padded to a fixed height. An overlay draws only
 * the cells its lines cover, so unpadded short lines let the chat underneath show
 * through. Pure: width handling is injected so tests need no terminal library.
 */

export interface FrameDeps {
	/** Visible terminal columns of a (possibly styled) string. */
	visibleWidth: (text: string) => number;
	/** Cuts a (possibly styled) string to `width` columns and pads it with spaces to exactly `width`. */
	fitPadded: (text: string, width: number) => string;
	/** Styles border characters. */
	border: (text: string) => string;
}

/** Rows and columns the border takes from the panel. */
export const FRAME_ROWS = 2;
export const FRAME_COLS = 2;

/** Inner size of a panel of `width` × `height`. At least 1 × 1. */
export function innerSize(
	width: number,
	height: number,
): { width: number; height: number } {
	return {
		width: Math.max(1, Math.floor(width) - FRAME_COLS),
		height: Math.max(1, Math.floor(height) - FRAME_ROWS),
	};
}

/**
 * Returns exactly `height` lines, each exactly `width` columns: a top border, `height - 2`
 * body lines (cut or padded), and a bottom border. Panels narrower than 4 columns or
 * shorter than 3 rows skip the border and only pad.
 */
export function framePanel(
	body: string[],
	width: number,
	height: number,
	deps: FrameDeps,
): string[] {
	const w = Math.max(1, Math.floor(width));
	const h = Math.max(1, Math.floor(height));
	if (w < 4 || h < 3) {
		const rows = body.slice(0, h);
		while (rows.length < h) rows.push("");
		return rows.map((line) => deps.fitPadded(line, w));
	}
	const inner = innerSize(w, h);
	const rows = body.slice(0, inner.height);
	while (rows.length < inner.height) rows.push("");
	const top = deps.border(`╭${"─".repeat(inner.width)}╮`);
	const bottom = deps.border(`╰${"─".repeat(inner.width)}╯`);
	const side = deps.border("│");
	return [
		top,
		...rows.map((line) => side + deps.fitPadded(line, inner.width) + side),
		bottom,
	];
}
