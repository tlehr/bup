'use strict';

/** Create the shared self check-in view for hall tablets and profile previews.
 * @param {Function} getTournament Supplies the current public tournament model.
 * @param {Function} submit Sends a check-in change.
 * @param {Function} onError Displays a failed change.
 * @returns {Object} Rendering, sizing and call-overlay methods.
 */
function createHallCheckIn(getTournament, submit, onError) {
	let self_check_in_chip_fit_cache = Object.create(null);
	let self_check_in_layout_fit_cache = new Map();
	let self_check_in_measure_probe = null;
	let self_check_in_fit_scheduled = false;
	let self_check_in_fit_roots = new Set();
	let self_check_in_called_overlay_timeout = null;
	let self_check_in_tabletoperator_waiting_ids = null;
	function split_person_name_parts(person) {
		const firstname = (person && person.firstname ? person.firstname : '').trim();
		const surname = ((person && (person.lastname || person.surname)) ? (person.lastname || person.surname) : '').trim();
		if (firstname || surname) {
			return {
				first_parts: firstname ? firstname.split(/\s+/).filter(Boolean) : [],
				surname,
			};
		}

		const fallback = person_display_name(person).trim();
		if (!fallback) {
			return { first_parts: [], surname: '' };
		}
		const parts = fallback.split(/\s+/).filter(Boolean);
		if (parts.length <= 1) {
			return { first_parts: parts, surname: '' };
		}
		return {
			first_parts: parts.slice(0, -1),
			surname: parts[parts.length - 1],
		};
	}

	function build_person_name_variants(person) {
		const { first_parts, surname } = split_person_name_parts(person);
		if (first_parts.length === 0) {
			return [person_display_name(person)];
		}

		const variants = [];
		const push_variant = (first_name_parts) => {
			const label = [...first_name_parts, surname].filter(Boolean).join(' ').trim();
			if (label && !variants.includes(label)) {
				variants.push(label);
			}
		};

		push_variant(first_parts);

		if (first_parts.length > 1) {
			push_variant([
				first_parts[0],
				...first_parts.slice(1).map(name => name[0] + '.'),
			]);
			push_variant([first_parts[0]]);
		}

		push_variant([first_parts[0][0] + '.']);
		return variants;
	}

	function get_self_check_in_matches() {
		return getTournament().matches
			.filter(m => m.setup && m.setup.state === 'preparation' && m.setup.is_match)
			.sort((a, b) => (a.setup.preparation_call_timestamp || 0) - (b.setup.preparation_call_timestamp || 0));
	}

	function self_check_in_participants(match) {
		const participants = [];
		match.setup.teams.forEach((team, team_index) => {
			team.players.forEach((player, player_index) => {
			participants.push({
				key: 'player_' + team_index + '_' + player_index + '_' + player.btp_id,
				role: 'player',
				match_id: match._id,
				participant_id: player.btp_id,
				label: person_display_name(player),
				label_variants: build_person_name_variants(player),
				checked_in: !!player.checked_in,
				now_tablet_on_court: player.now_tablet_on_court || getTournament().activeOperators?.[player.btp_id] || false,
				waiting_as_tabletoperator: is_player_waiting_as_tabletoperator(player),
				entry_status: btp_entry_status.player_blocking_status(match, player, team),
			});
		});
	});

		if (match.setup.umpire && match.setup.umpire.btp_id != null) {
			participants.push({
				key: 'umpire_' + match.setup.umpire.btp_id,
				role: 'umpire',
				match_id: match._id,
				participant_id: match.setup.umpire.btp_id,
				label: person_display_name(match.setup.umpire),
				label_variants: build_person_name_variants(match.setup.umpire),
				checked_in: !!match.setup.umpire.checked_in,
				role_label: ci18n('Umpire'),
			});
		}

		if (match.setup.service_judge && match.setup.service_judge.btp_id != null) {
			participants.push({
				key: 'service_judge_' + match.setup.service_judge.btp_id,
				role: 'service_judge',
				match_id: match._id,
				participant_id: match.setup.service_judge.btp_id,
				label: person_display_name(match.setup.service_judge),
				label_variants: build_person_name_variants(match.setup.service_judge),
				checked_in: !!match.setup.service_judge.checked_in,
				role_label: ci18n('Service judge'),
			});
		}

		if (Array.isArray(match.setup.tabletoperators)) {
			match.setup.tabletoperators.forEach((operator, index) => {
				participants.push({
					key: 'tabletoperator_' + index + '_' + operator.btp_id,
					role: 'tabletoperator',
					match_id: match._id,
					participant_id: operator.btp_id,
					label: person_display_name(operator),
					label_variants: build_person_name_variants(operator),
					checked_in: !!operator.checked_in,
					role_label: ci18n('Tablet operator'),
				});
			});
		}

		return participants;
	}

	function resolve_self_check_in_court_label(match) {
		const current_match = utils.find(getTournament().matches, (m) => m._id === match._id) || match;
		const court_id = (match.setup && match.setup.court_id) || (current_match.setup && current_match.setup.court_id);
		let court = null;
		if (court_id && getTournament().courts_by_id && getTournament().courts_by_id[court_id]) {
			court = getTournament().courts_by_id[court_id];
		}
		if (!court && Array.isArray(getTournament().courts)) {
			court = getTournament().courts.find((c) => c._id === court_id)
				|| getTournament().courts.find((c) => c.match_id === match._id)
				|| getTournament().courts.find((c) => current_match && c.match_id === current_match._id)
				|| getTournament().courts.find((c) => match.btp_id && c.match_id === ('btp_' + match.btp_id))
				|| getTournament().courts.find((c) => current_match && current_match.btp_id && c.match_id === ('btp_' + current_match.btp_id));
		}
		if (!court || !court.num) {
			return '';
		}
		return ci18n('Court') + ' ' + court.num;
	}

	/**
	 * Apply a participant's current attendance and lock state to an existing button.
	 * @param {HTMLButtonElement} chip - Mounted participant button.
	 * @param {Object} participant - Current participant and eligibility information.
	 * @returns {void}
	 */
	function updateChip(chip, participant) {
		const locked = is_self_check_in_participant_locked(participant);
		chip.classList.toggle('self_check_in_chip_ready', participant.checked_in);
		chip.classList.toggle('self_check_in_chip_waiting', !participant.checked_in);
		chip.classList.toggle('self_check_in_chip_locked', locked);
		chip.classList.toggle('self_check_in_chip_entry_blocked', !!participant.entry_status);
		const pressed = String(participant.checked_in);
		if (chip.getAttribute('aria-pressed') !== pressed) chip.setAttribute('aria-pressed', pressed);
		if (chip.disabled !== locked) chip.disabled = locked;
		if (participant.entry_status) {
			const match = utils.find(getTournament().matches, m => m._id === participant.match_id);
			chip.title = ci18n('match:player:entry_blocked', {event_name:match?.setup?.event_name || '',status:participant.entry_status});
		} else chip.removeAttribute('title');
	}

	function render_self_check_in_chip(container, participant, readOnly = false) {
		const chip = uiu.el(container, 'button', {
			type: 'button',
			class: 'self_check_in_chip' + (participant.role_label ? ' self_check_in_chip_with_role' : ''),
			'data-role': participant.role, 'data-bts-ui':'action-tile', 'data-variant':'attendance',
			'data-match_id': participant.match_id,
			'data-participant_id': participant.participant_id,
			'data-participant-key': participant.key,
		});
		updateChip(chip, participant);
		if (participant.role_label) {
			uiu.el(chip, 'span', {class:'self_check_in_chip_role','data-part':'role'}, participant.role_label);
		}
		const cached_fit = self_check_in_chip_fit_cache[participant.key];
		const initial_label = cached_fit ? cached_fit.label : participant.label;
		const name_el = uiu.el(chip, 'span', {class:'self_check_in_chip_name','data-part':'name'}, initial_label);
		chip._name_el = name_el;
		chip._label_variants = participant.label_variants || [participant.label];
		chip._participant_key = participant.key;
		if (cached_fit && cached_fit.font_size) {
			name_el.style.fontSize = cached_fit.font_size;
		}
		if (readOnly) return;
		chip.addEventListener('click', function(ev) {
			ev.stopPropagation();
			if (chip.disabled) {
				ev.preventDefault();
				return;
			}
			const checked_in = !chip.classList.contains('self_check_in_chip_ready');
			const payload = {
				tournament_key: getTournament().key,
				match_id: participant.match_id,
				checked_in,
			};

			if (participant.role === 'player') {
				payload.type = 'match_player_check_in';
				payload.player_id = participant.participant_id;
			} else {
				payload.type = 'match_participant_check_in';
				payload.role = participant.role;
				payload.participant_id = participant.participant_id;
			}

			submit(payload, function(err) {
				if (err) {
					return onError(err);
				}
			});
		});
	}

	function is_self_check_in_participant_locked(participant) {
		return participant && participant.role === 'player' && !!(participant.entry_status || participant.now_tablet_on_court || participant.waiting_as_tabletoperator);
	}

	function get_self_check_in_tabletoperator_waiting_ids() {
		if (self_check_in_tabletoperator_waiting_ids) {
			return self_check_in_tabletoperator_waiting_ids;
		}
		const waiting_ids = new Set();
		const tabletoperators = Array.isArray(getTournament() && getTournament().tabletoperators) ? getTournament().tabletoperators : [];
		tabletoperators.forEach((entry) => {
			if (!entry || entry.court != null || !Array.isArray(entry.tabletoperator)) {
				return;
			}
			entry.tabletoperator.forEach((operator) => {
				if (operator && operator.btp_id != null) {
					waiting_ids.add(String(operator.btp_id));
				}
			});
		});
		self_check_in_tabletoperator_waiting_ids = waiting_ids;
		return self_check_in_tabletoperator_waiting_ids;
	}

	function is_player_waiting_as_tabletoperator(player) {
		const player_btp_id = player && player.btp_id;
		if (player_btp_id == null) {
			return false;
		}
		return get_self_check_in_tabletoperator_waiting_ids().has(String(player_btp_id));
	}

	function fit_self_check_in_chip(chip) {
		const name_el = chip._name_el;
		const variants = chip._label_variants || [name_el.textContent];
		if (!name_el.dataset.baseFontSize) {
			const previous_font_size = name_el.style.fontSize;
			name_el.style.fontSize = '';
			name_el.dataset.baseFontSize = String(parseFloat(window.getComputedStyle(name_el).fontSize));
			name_el.style.fontSize = previous_font_size;
		}
		const chip_style = window.getComputedStyle(chip);
		const css_base_font_size = Number(name_el.dataset.baseFontSize) || 16;
		const role_el = chip.querySelector('.self_check_in_chip_role');
		const available_height = chip.clientHeight
			- parseFloat(chip_style.paddingTop || 0)
			- parseFloat(chip_style.paddingBottom || 0)
			- (role_el ? role_el.offsetHeight + parseFloat(chip_style.gap || 0) : 0);
		const height_based_font_size = Math.max(
			css_base_font_size,
			available_height * (role_el ? 0.58 : 0.7)
		);
		const base_font_size = height_based_font_size;
		const available_width = chip.clientWidth
			- parseFloat(chip_style.paddingLeft || 0)
			- parseFloat(chip_style.paddingRight || 0);
		const measure_text_width = (text, font_size_px) => {
			if (!self_check_in_measure_probe) {
				self_check_in_measure_probe = document.createElement('span');
				self_check_in_measure_probe.className = 'bts-ui-measure-probe';
				document.body.appendChild(self_check_in_measure_probe);
			}
			const probe = self_check_in_measure_probe;
			probe.textContent = text;
			const name_style = window.getComputedStyle(name_el);
			probe.style.fontFamily = name_style.fontFamily;
			probe.style.fontWeight = name_style.fontWeight;
			probe.style.fontStyle = name_style.fontStyle;
			probe.style.fontStretch = name_style.fontStretch;
			probe.style.fontVariant = name_style.fontVariant;
			probe.style.fontSize = font_size_px + 'px';
			probe.style.lineHeight = name_style.lineHeight;
			probe.style.letterSpacing = window.getComputedStyle(name_el).letterSpacing;
			const width = probe.getBoundingClientRect().width;
			return width;
		};
		const min_font_size = Math.max(base_font_size * 0.18, 8);
		const line_height_factor = 1.2;
		const max_font_by_height = Math.max(min_font_size, (available_height / line_height_factor) * 0.98);
		const layout_fit_cache_key = JSON.stringify({
			variants,
			width: Math.round(available_width),
			height: Math.round(available_height),
			base_font_size: Math.round(base_font_size * 10) / 10,
			min_font_size: Math.round(min_font_size * 10) / 10,
			max_font_by_height: Math.round(max_font_by_height * 10) / 10,
		});
		const cached_layout_fit = self_check_in_layout_fit_cache.get(layout_fit_cache_key);
		if (cached_layout_fit) {
			name_el.textContent = cached_layout_fit.label;
			name_el.style.fontSize = cached_layout_fit.font_size;
			self_check_in_chip_fit_cache[chip._participant_key] = cached_layout_fit;
			return;
		}
		let best = null;

		for (const variant of variants) {
			const width_at_base = measure_text_width(variant, base_font_size);
			const width_ratio = available_width / Math.max(width_at_base, 1);
			const width_limited_font_size = base_font_size * width_ratio * 0.98;
			const fitted_font_size = Math.max(
				min_font_size,
				Math.min(base_font_size, max_font_by_height, width_limited_font_size)
			);

			if (!best || fitted_font_size > best.font_size + 0.05) {
				best = {
					label: variant,
					font_size: fitted_font_size,
				};
			}
		}

		const chosen = best || {
			label: variants[variants.length - 1],
			font_size: min_font_size,
		};
		name_el.textContent = chosen.label;
		name_el.style.fontSize = chosen.font_size + 'px';
		const chosen_fit = {
			label: chosen.label,
			font_size: name_el.style.fontSize,
		};
		self_check_in_layout_fit_cache.set(layout_fit_cache_key, chosen_fit);
		self_check_in_chip_fit_cache[chip._participant_key] = chosen_fit;
	}

	function fit_self_check_in_card(card) {
		const card_height = card.clientHeight || 0;
		if (card_height > 0) {
			const header_height = Math.max(56, Math.min(card_height * 0.26, 140));
			card.style.setProperty('--self-check-in-header-height', header_height + 'px');
			card.style.setProperty('--self-check-in-header-gap', Math.max(4, Math.min(header_height * 0.06, 12)) + 'px');
			card.style.setProperty('--self-check-in-number-font-size', Math.max(18, Math.min(header_height * 0.18, 34)) + 'px');
			card.style.setProperty('--self-check-in-event-font-size', Math.max(26, Math.min(header_height * 0.3, 54)) + 'px');
			card.style.setProperty('--self-check-in-meta-font-size', Math.max(18, Math.min(header_height * 0.18, 34)) + 'px');
			card.style.setProperty('--self-check-in-status-font-size', Math.max(18, Math.min(header_height * 0.18, 34)) + 'px');
			const heading = card.querySelector('.self_check_in_match_heading');
			const header_gap = Math.max(4, Math.min(header_height * 0.06, 12));
			if (heading) {
				const available_header_height = Math.max(24, header_height - header_gap);
				if (heading.scrollHeight > available_header_height + 1) {
					const ratio = available_header_height / Math.max(heading.scrollHeight, 1);
					card.style.setProperty('--self-check-in-number-font-size', Math.max(14, Math.min(header_height * 0.18 * ratio * 0.98, 34)) + 'px');
					card.style.setProperty('--self-check-in-event-font-size', Math.max(18, Math.min(header_height * 0.3 * ratio * 0.98, 54)) + 'px');
					card.style.setProperty('--self-check-in-meta-font-size', Math.max(14, Math.min(header_height * 0.18 * ratio * 0.98, 34)) + 'px');
					card.style.setProperty('--self-check-in-status-font-size', Math.max(14, Math.min(header_height * 0.18 * ratio * 0.98, 34)) + 'px');
				}
			}
		}
		card.querySelectorAll('.self_check_in_chip').forEach(fit_self_check_in_chip);
		card.style.visibility = 'visible';
	}

	/**
	 * Check whether the match can be called based on its displayed participants.
	 * @param {Object[]} participants - Players and officials assigned to the match.
	 * @returns {boolean} Whether all participants are present and eligible.
	 */
	function allParticipantsReady(participants) {
		return participants.length > 0 && participants.every(p => p.checked_in && !p.entry_status);
	}

	function render_self_check_in_match_card(container, match, do_fit, readOnly = false, participants = self_check_in_participants(match)) {
		if (do_fit === undefined) {
			do_fit = true;
		}
		const all_ready = allParticipantsReady(participants);
		const columns = participants.length <= 3 ? 1 : 2;
		const rows = Math.ceil(participants.length / columns);
		const has_officials = participants.some((participant) => !!participant.role_label);
		const card = uiu.el(container, 'section', {
			'class': 'self_check_in_match ' + (all_ready ? 'self_check_in_match_ready' : 'self_check_in_match_waiting'),
		});
		card.setAttribute('data-match-id', String(match._id));
		card.setAttribute('data-rows', String(rows));

		const heading = uiu.el(card, 'div', 'self_check_in_match_heading');
		const left = uiu.el(heading, 'div', 'self_check_in_match_heading_left');
		const top_row = uiu.el(left, 'div', 'self_check_in_match_top_row');
		uiu.el(top_row, 'div', 'self_check_in_match_number', '#' + match.setup.match_num);
		uiu.el(top_row, 'div', 'self_check_in_match_status', ci18n(all_ready ? 'Self-Check-In: ready' : 'Self-Check-In: waiting'));
		const event_row = uiu.el(left, 'div', 'self_check_in_match_event_row');
		uiu.el(event_row, 'div', 'self_check_in_match_event', match.setup.event_name || '');
		uiu.el(event_row, 'div', 'self_check_in_match_court', resolve_self_check_in_court_label(match));

		const meta = [];
		if (match.setup.scheduled_time_str) {
			meta.push(match.setup.scheduled_time_str);
		}
		if (match.setup.location_id) {
			const loc = utils.find(getTournament().locations, l => l._id === match.setup.location_id);
			if (loc && loc.name) {
				meta.push(loc.name);
			}
		}
		if (meta.length > 0) {
			uiu.el(left, 'div', 'self_check_in_match_meta', meta.join(' • '));
		}

		const chips = uiu.el(card, 'div', 'self_check_in_chips');
		chips.setAttribute('data-columns', String(columns));
		chips.setAttribute('data-rows', String(rows));
		chips.setAttribute('data-has-officials', has_officials ? '1' : '0');
		participants.forEach((participant) => render_self_check_in_chip(chips, participant, readOnly));
		if (do_fit) {
			schedule_fit_self_check_in_cards(card);
		}
	}

	function calc_self_check_in_grid(match_count) {
		if (match_count <= 1) {
			return { cols: 1, rows: 1 };
		}

		let best = null;
		for (let cols = 1; cols <= match_count; cols++) {
			for (let rows = 1; rows <= cols; rows++) {
				const area = cols * rows;
				if (area < match_count) {
					continue;
				}

				const candidate = {
					cols,
					rows,
					area,
					diff: cols - rows,
				};

				if (
					!best ||
					candidate.cols < best.cols ||
					(candidate.cols === best.cols && candidate.area < best.area) ||
					(candidate.cols === best.cols && candidate.area === best.area && candidate.diff < best.diff)
				) {
					best = candidate;
				}
			}
			if (best && best.cols === cols) {
				break;
			}
		}

		return { cols: best.cols, rows: best.rows };
	}

	const layouts = new WeakMap();

	function render_self_check_in(container, options = {}) {
		self_check_in_tabletoperator_waiting_ids = null;
		const matches = options.matches || get_self_check_in_matches();
		const groups = matches.map(self_check_in_participants);
		const layout = JSON.stringify([ci18n.get_lang(), !!options.readOnly, matches.map((match, index) => [
			match._id, match.setup.match_num, match.setup.event_name, match.setup.scheduled_time_str,
			resolve_self_check_in_court_label(match), getTournament().locations.find(l => l._id === match.setup.location_id)?.name,
			groups[index].map(p => [p.key, p.label, p.label_variants, p.role_label]),
		])]);
		const listNode = container.querySelector(':scope > .self_check_in_list');
		if (listNode && layout === layouts.get(container)) {
			groups.forEach((participants, index) => {
				const card = listNode.children[index];
				const ready = allParticipantsReady(participants);
				const status = card.querySelector('.self_check_in_match_status');
				const label = ci18n(ready ? 'Self-Check-In: ready' : 'Self-Check-In: waiting');
				card.classList.toggle('self_check_in_match_ready', ready);
				card.classList.toggle('self_check_in_match_waiting', !ready);
				if (status.textContent !== label) status.textContent = label;
				const chips = card.querySelectorAll('.self_check_in_chip');
				participants.forEach((p, i) => updateChip(chips[i], p));
			});
			return;
		}
		layouts.set(container, layout);
		uiu.empty(container);
		container.setAttribute('data-match-count', String(matches.length));
		if (matches.length === 0) {
			uiu.el(container, 'div', 'self_check_in_empty', ci18n('Self-Check-In: empty'));
			return;
		}

		const list = uiu.el(container, 'div', 'self_check_in_list');
		const grid = calc_self_check_in_grid(matches.length);
		const display_cols = grid.rows;
		const display_rows = grid.cols;
		const density = Math.max(display_cols, display_rows);
		let scale = Math.max(0.42, Math.min(1, 1.75 / density));
		if (display_cols === 2) {
			scale *= 1.5;
		} else if (display_cols === 1) {
			scale *= 2;
		}
		scale = Math.min(scale, 2);
		const chip_name_scale = Math.max(0.9, Math.min(1.75, 3 / display_rows));
		const chip_box_scale = Math.max(0.72, Math.min(1.6, 2.4 / display_rows));
		list.style.gridTemplateColumns = 'repeat(' + display_cols + ', minmax(0, 1fr))';
		list.style.gridTemplateRows = 'repeat(' + display_rows + ', minmax(0, 1fr))';
		list.style.setProperty('--self-check-in-scale', String(scale));
		list.style.setProperty('--self-check-in-chip-name-scale', String(chip_name_scale));
		list.style.setProperty('--self-check-in-chip-box-scale', String(chip_box_scale));
		matches.forEach((match, index) => render_self_check_in_match_card(list, match, false, options.readOnly, groups[index]));
		schedule_fit_self_check_in_cards(list);
	}

	function show_self_check_in_called_match(match) {
		const container = document.querySelector('.self_check_in_container');
		if (!container || !match || !match.setup) {
			return;
		}

		const existing = container.querySelector('.self_check_in_called_overlay');
		if (existing) {
			existing.remove();
		}

		const overlay = uiu.el(container, 'div', 'self_check_in_called_overlay');
		const backdrop = uiu.el(overlay, 'div', 'self_check_in_called_overlay_backdrop');
		backdrop.addEventListener('click', () => overlay.remove());
		const card_host = uiu.el(overlay, 'div', 'self_check_in_called_overlay_host');
		render_self_check_in_match_card(card_host, match, false, true);
		const card = card_host.querySelector('.self_check_in_match');
		if (card) {
			card.classList.add('self_check_in_called_overlay_card');
			const status_el = card.querySelector('.self_check_in_match_status');
			if (status_el) {
				status_el.textContent = ci18n('Self-Check-In: called');
			}
			schedule_fit_self_check_in_cards(card);
		}

		if (self_check_in_called_overlay_timeout) {
			clearTimeout(self_check_in_called_overlay_timeout);
		}
		const overlay_duration_ms = Math.max(1000, Number(getTournament().self_check_in_called_overlay_duration_ms || 12000));
		self_check_in_called_overlay_timeout = setTimeout(() => {
			if (overlay.isConnected) {
				overlay.remove();
			}
			self_check_in_called_overlay_timeout = null;
		}, overlay_duration_ms);
	}

	function schedule_fit_self_check_in_cards(scope) {
		self_check_in_fit_roots.add(scope || document);
		if (self_check_in_fit_scheduled) {
			return;
		}
		self_check_in_fit_scheduled = true;
		requestAnimationFrame(() => {
			requestAnimationFrame(() => {
				const cards = new Set();
				self_check_in_fit_roots.forEach((root) => {
					if (!root) {
						return;
					}
					if (root.classList && root.classList.contains('self_check_in_match')) {
						cards.add(root);
					}
					root.querySelectorAll?.('.self_check_in_match').forEach((card) => cards.add(card));
				});
				self_check_in_fit_roots.clear();
				self_check_in_fit_scheduled = false;
				cards.forEach((card) => {
					if (card && card.isConnected) {
						fit_self_check_in_card(card);
					}
				});
			});
		});
	}


	function resetFit() {
		self_check_in_chip_fit_cache = Object.create(null);
		self_check_in_layout_fit_cache.clear();
	}

	function person_display_name(person) {
		return person?.name || [person?.firstname, person?.lastname || person?.surname].filter(Boolean).join(' ');
	}

	return {render:render_self_check_in, fit:fit_self_check_in_card, called:show_self_check_in_called_match, resetFit};
}
