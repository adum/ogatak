"use strict";

// The grapher is called frequently (at 5 Hz) and always does a full draw.
// It is also sometimes called immediately when a change is made, in order to feel snappier.
//
// The graph runs down the screen beside the board, one step per move. Values are from Black's point of view and
// increase to the right, so anything left of the midline means White is ahead, and anything right of it means
// Black is. The major values (winrate or score, as the user chooses) are drawn as a solid area between the
// midline and the values, which is white on White's side and black on Black's side. The minor values are just
// a line on top of that.

const white_guide_colour = "#ffffff2e";							// The faint lines showing the scale, and their labels.
const black_guide_colour = "#00000030";
const white_label_colour = "#ffffff90";
const black_label_colour = "#00000090";
const midline_colour = "#0000001a";

const guessed_alpha = 0.4;										// For the parts of the area that are merely interpolated.

function init() {

	return Object.assign(Object.create(grapher_prototype), {

		canvas: document.getElementById("graphcanvas"),
		positioncanvas: document.getElementById("graphpositioncanvas"),
		handle: document.getElementById("graphhandle"),

		ctx: document.getElementById("graphcanvas").getContext("2d"),
		posctx: document.getElementById("graphpositioncanvas").getContext("2d"),

		draw_x_offset: 0,									// These are all to be set later. Every coordinate is based
		draw_y_offset: 0,									// on the drawable sizes, then shifted by the offsets.
		drawable_width: 0,
		drawable_height: 0,

		panel_width: 0,										// The background behind it all, which starts at 0,0 and is a
		panel_height: 0,									// bit bigger than the drawable area. Also to be set later.

		is_entirely_main_line: false,						// Cached so draw_position() knows what colour to use cheaply.

		dragging: false,									// Used in __start_spinners.js. These 2 are for
		pending_mousemove_y: null,							// dragging the mouse up and down on the graph.

		handle_dragging: false,								// Used in __start_spinners.js. These 4 are for the
		pending_handle_drag_x: null,						// resize handle, which adjusts config.graph_width
		handle_drag_start_x: 0,								// by the mouse's movement since the drag started,
		handle_drag_start_width: 0,							// so there's no jump on grabbing the handle.

		non_auto_call_count: 0,								// For debugging.

	});
}

let grapher_prototype = {

	too_small_to_draw: function() {
		return this.drawable_width < 24 || this.drawable_height < 24;
	},

	reset_grapher: function(ieml) {

		this.is_entirely_main_line = ieml;

		// Set canvas and positioncanvas

		this.canvas.width = this.positioncanvas.width = config.graph_width;
		this.canvas.height = this.positioncanvas.height = board_drawer.canvas.height + 48;

		// X stuff

		let visible_width = Math.max(0, Math.min(this.canvas.width, window.innerWidth - this.canvas.getBoundingClientRect().left));
		this.draw_x_offset = 8;
		this.drawable_width = Math.max(0, visible_width - (this.draw_x_offset * 2));

		// Y stuff: we draw from the board's top line to its bottom line. Note that if coordinates are
		// shown, the board canvas has an extra square for them, below the board itself.

		let square_size = board_drawer.square_size || 16;	// In case we somehow call this before the first board draw, which should be impossible.
		let board_height = Math.max(0, board_drawer.canvas.height - (config.coordinates ? square_size : 0));

		this.draw_y_offset = Math.floor(square_size / 2);
		this.drawable_height = Math.max(0, board_height - (this.draw_y_offset * 2));

		// The panel is as wide as the visible part of the canvas, and as high as the board...

		this.panel_width = visible_width;
		this.panel_height = board_height;
	},

	draw_graph: function(node, is_auto_call) {

		if (!is_auto_call) {
			this.non_auto_call_count++;
		}

		let end_node = node.get_end();
		this.reset_grapher(end_node.is_main_line());

		if (this.too_small_to_draw()) {
			return;
		}

		let history = end_node.history();

		let scores = [];													// From Black's POV (-Inf...Inf, but rescaled later to 0..1) or null
		let winrates = [];													// From Black's POV (0..1) or null

		let abs_score_max = 5;

		for (let h_node of history) {

			let score = h_node.stored_score();								// Possibly null
			if (typeof score === "number") {
				if ( score > abs_score_max) abs_score_max =  score;
				if (-score > abs_score_max) abs_score_max = -score;
			}
			scores.push(score);

			let winrate = h_node.stored_winrate();							// Possibly null
			winrates.push(winrate);

		}

		// Normalise our scores to the 0..1 range...

		for (let n = 0; n < scores.length; n++) {
			if (scores[n] !== null) {
				scores[n] = (scores[n] + abs_score_max) / (abs_score_max * 2);
			}
		}

		// With everything we need present in the arrays, we can draw...
		// The guide is a pair of lines either side of the midline, to show the scale: how far out (as a
		// fraction of the drawable width), and what to call them.

		let major = null;
		let minor = null;
		let guide = null;

		if (config.graph_type === 1) {				// Winrate

			major = winrates;
			minor = scores;
			guide = {offset: 0.25, white: "W 75%", black: "B 75%"};

		} else if (config.graph_type === 2) {		// Score

			major = scores;
			minor = winrates;

			let points = guide_points(abs_score_max);
			guide = {offset: points / (abs_score_max * 2), white: `W+${points}`, black: `B+${points}`};
		}

		this.__draw_background();

		if (major) {
			this.__draw_area(node, major);
		}

		this.__draw_midline();

		if (guide) {
			this.__draw_guide(guide);
		}

		if (minor) {
			this.__draw_tracker(node, minor, config.minor_graph_linewidth, config.graph_minor_colour);
		}

		this.draw_position(node, true);

	},

	__draw_background: function() {
		this.ctx.fillStyle = config.graph_bg_colour;
		this.ctx.fillRect(0, 0, this.panel_width, this.panel_height);
	},

	__draw_area: function(node, vals) {

		// Assumes vals are normalised to 0..1 range
		//
		// Draws the area between the midline and the values, in White's colours left of the midline and in
		// Black's colours right of it. Where there are values for consecutive positions, it's solid. Across
		// any gap between known values, where all we can do is interpolate, it's faint with a dashed edge.

		let ctx = this.ctx;

		let graph_depth = node.get_root().graph_depth;
		let mid = this.draw_x_offset + (this.drawable_width / 2);

		// Make the 2 shapes..........................................................................

		let known = new Path2D();
		let guessed = new Path2D();

		let prev = null;							// The last position with a value, as {n, gx, gy}
		let in_run = false;							// Whether the known shape has a part still to be closed.

		for (let n = 0; n < vals.length; n++) {

			if (typeof vals[n] !== "number") {
				continue;
			}

			let gx = this.draw_x_offset + (this.drawable_width * vals[n]);
			let gy = this.draw_y_offset + (this.drawable_height * n / graph_depth);

			if (prev) {

				if (prev.n === n - 1) {

					if (!in_run) {
						known.moveTo(mid, prev.gy);
						known.lineTo(prev.gx, prev.gy);
						in_run = true;
					}

					known.lineTo(gx, gy);

				} else {

					if (in_run) {
						known.lineTo(mid, prev.gy);
						known.closePath();
						in_run = false;
					}

					guessed.moveTo(mid, prev.gy);
					guessed.lineTo(prev.gx, prev.gy);
					guessed.lineTo(gx, gy);
					guessed.lineTo(mid, gy);
					guessed.closePath();
				}
			}

			prev = {n, gx, gy};
		}

		if (in_run) {
			known.lineTo(mid, prev.gy);
			known.closePath();
		}

		// Draw each side of the midline in its own colours, by clipping to that side.................

		let sides = [
			{x: 0, width: mid, fill: config.graph_white_colour, edge: config.graph_white_edge_colour},
			{x: mid, width: this.canvas.width - mid, fill: config.graph_black_colour, edge: config.graph_black_edge_colour},
		];

		for (let side of sides) {

			ctx.save();

			ctx.beginPath();
			ctx.rect(side.x, 0, side.width, this.canvas.height);
			ctx.clip();

			ctx.fillStyle = side.fill;

			ctx.globalAlpha = guessed_alpha;
			ctx.fill(guessed);
			ctx.globalAlpha = 1;
			ctx.fill(known);

			this.__draw_tracker(node, vals, config.major_graph_linewidth, side.edge);		// The edge of the area.

			ctx.restore();
		}
	},

	__draw_tracker: function(node, vals, linewidth, colour) {

		// Assumes vals are normalised to 0..1 range

		if (linewidth <= 0) {
			return;
		}

		let ctx = this.ctx;
		ctx.lineWidth = linewidth;
		ctx.lineJoin = "round";
		ctx.strokeStyle = colour;

		let graph_depth = node.get_root().graph_depth;

		// Draw solid portions.....................................................................

		let started = false;

		for (let n = 0; n <= vals.length; n++) {				// Deliberate "out-by-1 error", so we end on a missing value.

			if (vals[n] === null || vals[n] === undefined) {
				if (started) {
					ctx.stroke();
					started = false;
				}
				continue;
			}

			let gx = this.draw_x_offset + (this.drawable_width * vals[n]);
			let gy = this.draw_y_offset + (this.drawable_height * n / graph_depth);

			if (!started) {
				if (typeof vals[n + 1] === "number") {
					ctx.beginPath();
					ctx.moveTo(gx, gy);
					started = true;
				}
			} else {
				ctx.lineTo(gx, gy);
			}
		}

		// Draw interpolations.....................................................................

		ctx.setLineDash([linewidth, linewidth * 2]);

		started = false;
		let seen_real_value = false;

		for (let n = 0; n < vals.length; n++) {

			if (typeof vals[n] !== "number") {

				if (!seen_real_value) {
					continue;
				}

				if (!started) {

					let gx = this.draw_x_offset + (this.drawable_width * vals[n - 1]);
					let gy = this.draw_y_offset + (this.drawable_height * (n - 1) / graph_depth);

					ctx.beginPath();
					ctx.moveTo(gx, gy);
					started = true;
				}

			} else {

				seen_real_value = true;

				if (started) {

					let gx = this.draw_x_offset + (this.drawable_width * vals[n]);
					let gy = this.draw_y_offset + (this.drawable_height * n / graph_depth);

					ctx.lineTo(gx, gy);
					ctx.stroke();
					started = false;
				}
			}
		}

		ctx.setLineDash([]);
	},

	__draw_midline: function() {

		let ctx = this.ctx;

		ctx.lineWidth = guide_linewidth();
		ctx.strokeStyle = midline_colour;

		let x = crisp(this.draw_x_offset + (this.drawable_width / 2), ctx.lineWidth);

		ctx.beginPath();
		ctx.moveTo(x, this.draw_y_offset);
		ctx.lineTo(x, this.draw_y_offset + this.drawable_height);
		ctx.stroke();

	},

	__draw_guide: function(guide) {

		// A faint line on each side of the midline, labelled above if there's room for that.
		// See draw_graph() for what the guide object is.

		let ctx = this.ctx;

		let mid = this.draw_x_offset + (this.drawable_width / 2);
		let dx = this.drawable_width * guide.offset;

		let font_size = Math.max(10, Math.min(18, Math.round(config.info_font_size * 0.85)));

		ctx.font = `bold ${font_size}px Arial`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";

		let half_label = Math.max(ctx.measureText(guide.white).width, ctx.measureText(guide.black).width) / 2;
		let labels_fit = (half_label + 2 <= dx) && (half_label + 2 <= mid - dx);		// i.e. clear of the midline and the panel's edge.

		let label_y = Math.max(this.draw_y_offset / 2, (font_size / 2) + 1);			// In the space above the drawable area.

		let items = [
			{x: mid - dx, text: guide.white, line_colour: white_guide_colour, text_colour: white_label_colour},
			{x: mid + dx, text: guide.black, line_colour: black_guide_colour, text_colour: black_label_colour},
		];

		ctx.lineWidth = guide_linewidth();

		for (let item of items) {

			let x = crisp(item.x, ctx.lineWidth);

			ctx.strokeStyle = item.line_colour;
			ctx.beginPath();
			ctx.moveTo(x, this.draw_y_offset);
			ctx.lineTo(x, this.draw_y_offset + this.drawable_height);
			ctx.stroke();

			if (labels_fit) {
				ctx.fillStyle = item.text_colour;
				ctx.fillText(item.text, item.x, label_y);
			}
		}
	},

	draw_position: function(node, skip_blanking = false) {

		let ctx = this.posctx;

		if (!skip_blanking) {
			ctx.clearRect(0, 0, this.positioncanvas.width, this.positioncanvas.height);
		}

		if (this.too_small_to_draw()) {
			return;
		}

		let graph_depth = node.get_root().graph_depth;

		let gy = crisp(this.draw_y_offset + (node.depth / graph_depth * this.drawable_height), config.major_graph_linewidth);

		// Position marker, a line right across the panel...

		ctx.lineWidth = config.major_graph_linewidth;
		ctx.strokeStyle = this.is_entirely_main_line ? config.graph_position_colour : config.graph_position_var_colour;	// Cached so we don't need to work it out.

		ctx.beginPath();
		ctx.moveTo(0, gy);
		ctx.lineTo(this.panel_width, gy);
		ctx.stroke();

		// Move number, with a dark outline so that it can be read against anything...

		let text = node.depth.toString();
		let tx = this.draw_x_offset + this.drawable_width;
		let ty = gy + (config.major_graph_linewidth / 2) + 3;

		ctx.textAlign = "right";
		ctx.textBaseline = "top";
		ctx.font = `${config.info_font_size}px Courier New`;

		ctx.lineWidth = 3;
		ctx.lineJoin = "round";
		ctx.strokeStyle = "#00000090";
		ctx.strokeText(text, tx, ty);

		ctx.fillStyle = "#ffffffff";
		ctx.fillText(text, tx, ty);
	},

	node_from_click: function(node, event) {

		if (!event) {
			return null;
		}

		return this.node_from_click_y(node, event.offsetY);
	},

	node_from_click_y: function(node, mousey) {

		if (typeof mousey !== "number" || this.too_small_to_draw()) {
			return null;
		}

		mousey -= this.draw_y_offset;

		let node_list = node.get_end().history();

		let click_depth = Math.round(node.get_root().graph_depth * mousey / this.drawable_height);

		if (click_depth < 0) click_depth = 0;
		if (click_depth >= node_list.length) click_depth = node_list.length - 1;

		return node_list[click_depth];
	},

};

function guide_linewidth() {				// For the midline and the guide lines.
	return (config.minor_graph_linewidth > 0) ? config.minor_graph_linewidth : 1;
}

function guide_points(abs_score_max) {

	// Which score to put the guide lines at: the biggest round number that's no more than 3/4 of the way out.

	let ret = 1;

	for (let n of [2, 5, 10, 20, 50, 100, 200]) {
		if (n <= abs_score_max * 0.75) {
			ret = n;
		}
	}

	return ret;
}

function crisp(val, linewidth) {

	// Where to draw a horizontal or vertical line that's meant to be at val, so that it's not blurred across
	// partial pixels: lines of odd width want to be centred in the middle of a pixel, and those of even width
	// between 2 pixels.

	if (linewidth % 2 === 1) {
		return Math.floor(val) + 0.5;
	} else {
		return Math.round(val);
	}
}



module.exports = init();
