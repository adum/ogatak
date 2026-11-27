"use strict";

// There are some issues around generating a query when the history has mid-game board edits. We handle these
// by specifying an "initial" position (generated from the latest edit node), but this has the following issues:
//
// 1. KataGo has no way to know how many prisoners there were in this "initial" position, which means it will
// miscount the score under Japanese rules. We deal with this by manually adjusting komi, though this assumes
// the board's caps_balance() is correct, which it might not be, e.g. if the user pastes a midgame position.
//
// 2. KataGo has no way to know how many handicap stones there were at the start, which means it will miscount
// the score under Chinese rules. We don't deal with this at all.

const {node_id_from_search_id, compare_versions, deep_equals} = require("./utils");

const default_maxvisits = 1000000;
const fast_maxvisits = 5;										// What the hub will ask for when in play policy mode.

let next_query_id = 1;

function new_query(query_node, eng_version = null, maxvisits = null, avoid_list = null) {

	if (typeof maxvisits !== "number") {						// Things will likely send null / undefined when not specifying.
		maxvisits = default_maxvisits;
	}

	if (!Array.isArray(avoid_list)) {
		avoid_list = [];
	}

	if (maxvisits < 2) {
		maxvisits = 2;											// Don't use 1, I think it only visits the root and doesn't suggest a move.
	}

	let board = query_node.get_board();

	let want_ownership = (typeof config.ownership_marks === "number" && config.ownership_marks !== 0);

	let o = {
		id: `${query_node.id}:${next_query_id++}`,
		rules: query_node.rules() || config.default_rules,
		komi: query_node.komi(),
		boardXSize: board.width,
		boardYSize: board.height,
		maxVisits: maxvisits,
		analysisPVLen: 32, 										// Was (config.analysis_pv_len - 1) but why not ask for whatever's available...
		reportDuringSearchEvery: config.report_every,
		includePolicy: true,
		includeOwnership: true,
		includeMovesOwnership: (want_ownership && config.ownership_per_move) ? true : false,

		overrideSettings: {
			reportAnalysisWinratesAs: "BLACK",
			wideRootNoise: config.wide_root_noise,
		}
	};

	if (maxvisits <= fast_maxvisits) {
		delete o.reportDuringSearchEvery;
	}

	// I don't like sending this if its empty, though I doubt it troubles KataGo...

	if (avoid_list.length > 0) {
		o.avoidMoves = [{
			player: board.active.toUpperCase(),
			moves: [],
			untilDepth: 1,
		}];
		for (let s of avoid_list) {
			o.avoidMoves[0].moves.push(board.gtp(s));
		}
	}

	// Some features of KataGo were added along the way, only set those if the engine version is adequate...

	if (eng_version && compare_versions(eng_version, [1,12,0]) >= 0) {
		if (config.fast_first_report && maxvisits > fast_maxvisits) {
			o.firstReportDuringSearchAfter = 0.05;
		}
	}

	// -----------------------------------------------------------------------------------------------------------------------------------------------
	// Whatever else we do, we make sure that KataGo will analyse from the POV of (query_node.get_board().active).

	o.initialStones = [];
	o.moves = [];

	for (let node of query_node.history_reversed()) {

		if (node.has_key("AB") || node.has_key("AW") || node.has_key("AE") || node.move_count() > 1) {

			// This node will serve as the setup position.
			// Note that stones from any B or W properties will be included in the setup.
			// Note that in territory rules, we need to adjust komi to account for captures (info which is lost when sending a setup position).

			o.initialStones = node.get_board().setup_list();
			if (o.rules.toLowerCase() === "japanese" || o.rules.toLowerCase() === "korean") {
				o.komi -= node.get_board().caps_balance();
			}
			break;

		} else if (node.move_count() === 1) {

			let key = node.has_key("B") ? "B" : "W";
			let s = node.get(key);

			// If the stone overwrites a previously-existing stone we will have to make this the setup position as above.

			if (node.parent && node.parent.get_board().state_at(s)) {
				o.initialStones = node.get_board().setup_list();
				if (o.rules.toLowerCase() === "japanese" || o.rules.toLowerCase() === "korean") {
					o.komi -= node.get_board().caps_balance();
				}
				break;
			}

			// The final move (i.e. the first one we see) will determine what colour KataGo plays but if
			// query_node.get_board().active is the unnatural player instead, we will need to use a setup.

			if (o.moves.length === 0) {
				if ((key === "B" && query_node.get_board().active === "b") || (key === "W" && query_node.get_board().active === "w")) {
					o.initialStones = query_node.get_board().setup_list();
					if (o.rules.toLowerCase() === "japanese" || o.rules.toLowerCase() === "korean") {
						o.komi -= query_node.get_board().caps_balance();
					}
					break;
				}
			}

			// But normally, this node can be included in the moves list.

			o.moves.push([key, node.get_board().gtp(s)]);		// Sends "pass" if s is not in-bounds.

		}
	}

	o.moves.reverse();

	if (o.moves.length === 0) {
		o.initialPlayer = query_node.get_board().active.toUpperCase();
	}

	return o;
}


// ------------------------------------------------------------------------------------------------
// Queries for the policy of KataGo's human SL network (only possible if KataGo was given a human model).
//
// This is a query of its own, rather than a setting added to the normal one, because:
//
// - The human network's predictions depend a lot on the last few moves, so it needs ignorePreRootHistory
//   to be false, which we don't want for our normal analysis.
// - The profile (see human_profiles.js) can then change without the normal search being restarted.
//
// All we want from it is the humanPolicy array, which needs no search, hence the single visit. The id
// tells us the node and the profile when the result comes back.

const human_query_prefix = "human!";

function new_human_query(query_node, eng_version, profile) {

	let o = new_query(query_node, eng_version, fast_maxvisits);

	o.id = `${human_query_prefix}${query_node.id}:${profile}:${next_query_id++}`;
	o.maxVisits = 1;
	o.includeOwnership = false;
	o.includeMovesOwnership = false;

	o.overrideSettings.humanSLProfile = profile;
	o.overrideSettings.ignorePreRootHistory = false;

	return o;
}

function is_human_query_id(s) {
	return typeof s === "string" && s.startsWith(human_query_prefix);
}

function parse_human_query_id(s) {					// "human!node_123:rank_5k:456" --> {node_id: "node_123", profile: "rank_5k"}
	let parts = is_human_query_id(s) ? s.slice(human_query_prefix.length).split(":") : [];
	return {
		node_id: parts[0] || "",
		profile: parts[1] || "",
	};
}


function compare_queries(a, b) {

	if (node_id_from_search_id(a.id) !== node_id_from_search_id(b.id)) {
		return false;
	}

	if (!deep_equals(a, b, true)) {					// 3rd param causes it to skip the id field.
		return false;
	}

	return true;

}


function compare_moves_arrays(arr1, arr2) {			// Arrays of format [["B", "K10"], ["W", "Q16"], etc...]

	if (arr1.length !== arr2.length) {
		return false;
	}

	for (let i = 0; i < arr1.length; i++) {
		if (arr1[i][0] !== arr2[i][0] || arr1[i][1] !== arr2[i][1]) {
			return false;
		}
	}

	return true;
}


module.exports = {default_maxvisits, fast_maxvisits, new_query, compare_queries, compare_moves_arrays,
	new_human_query, is_human_query_id, parse_human_query_id};
