"use strict";

// KataGo's human SL network (b18c384nbt-humanv0) predicts the moves of human players. Who it imitates is
// chosen by a "profile" string, sent to KataGo as humanSLProfile. These are the ones we offer, weakest first:
// every rank from 20k to 9d (in the modern, post-AlphaZero opening style), then recent pros.
//
// KataGo has more, which we don't use: preaz_* for the older style, pros of any year from 1800, and pairs of
// ranks for games between players of different strength.

const profiles = [];

for (let n = 20; n >= 1; n--) {
	profiles.push({profile: `rank_${n}k`, label: `${n}k`});
}

for (let n = 1; n <= 9; n++) {
	profiles.push({profile: `rank_${n}d`, label: `${n}d`});
}

profiles.push({profile: "proyear_2023", label: "pro"});

const default_profile = "rank_5k";

function index_of(profile) {
	return profiles.findIndex(o => o.profile === profile);
}

function is_valid(profile) {
	return index_of(profile) !== -1;
}

function label(profile) {							// e.g. "rank_5k" --> "5k"
	let i = index_of(profile);
	return (i === -1) ? "??" : profiles[i].label;
}

function step(profile, n) {							// The profile n places stronger (weaker if n is negative), stopping at either end.
	let i = index_of(profile);
	if (i === -1) {
		return default_profile;
	}
	i += n;
	if (i < 0) i = 0;
	if (i > profiles.length - 1) i = profiles.length - 1;
	return profiles[i].profile;
}



module.exports = {default_profile, is_valid, label, step};
