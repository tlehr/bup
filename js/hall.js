/* global cmatch, ci18n, createHallCheckIn, uiu */
'use strict';

// The shared scoreboard renderer reads the active tournament from this binding.
var curt;
(() => {
	const params = new URLSearchParams(location.search);
	const view = params.get('view');
	const titles = {upcoming:'Spielübersicht',current_matches:'Aktuelle Spiele',next_matches:'Nächste Spiele',self_check_in:'Selbstanmeldung'};
	const notice = document.getElementById('hall-connection');
	const main = document.querySelector('main');
	if (!Object.hasOwn(titles,view)) {notice.textContent = 'Unbekannte Turnieranzeige'; return;}
	const checkIn = view === 'self_check_in';
	const key = params.get('tournament') || 'default';
	const pending = new Map();
	const matches = new Map();
	let socket, ready = false, sequence = 0, reconnectDelay = 500;
	let model = {};
	const show = text => {notice.textContent = text;notice.hidden = !text;};
	const tablet = createHallCheckIn(() => curt, (request,done) => {
		if (!ready || socket.readyState !== WebSocket.OPEN) return done(new Error('Verbindung unterbrochen'));
		const rid = ++sequence;
		pending.set(rid,done);
		socket.send(JSON.stringify({type:'hall_check_in',rid,match_id:request.match_id,role:request.role || 'player',
			participant_id:request.participant_id ?? request.player_id,checked_in:request.checked_in}));
	},error => show(error.message));
	document.title = titles[view];
	ci18n.register_all();
	ci18n.init();
	main.classList.add(checkIn ? 'main_self_check_in' : 'main_upcoming');
	const self = checkIn && uiu.el(main,'div','self_check_in_container');
	const courts = ['upcoming','current_matches'].includes(view) && uiu.el(main,'div','courts_container');
	const next = ['upcoming','next_matches'].includes(view) && uiu.el(main,'div','upcoming_container');
	if (!checkIn) main.addEventListener('click',() => {
		if (document.fullscreenElement) document.exitFullscreen();
		else document.documentElement.requestFullscreen?.().catch(() => {});
	});
	else window.addEventListener('resize',() => {
		if (curt) {tablet.resetFit(); self.querySelectorAll('.self_check_in_match').forEach(tablet.fit);}
	});

	function render(state,reset) {
		if (reset) {matches.clear();model = {};}
		for (const [id,match] of Object.entries(state.matches || {})) {
			if (match) matches.set(id,match.setup ? match : {...matches.get(id),...match});
			else matches.delete(id);
		}
		for (const key of ['meta','locations','courts','tabletoperators']) if (state[key]) model[key] = state[key];
		curt = {...model.meta,key,locations:model.locations,courts:model.courts,tabletoperators:model.tabletoperators,matches:[...matches.values()]};
		if (curt.language && curt.language !== 'auto') ci18n.switch_language(curt.language);
		else ci18n.init();
		cmatch.prepare_render(curt);
		cmatch.invalidate_tabletoperator_status_index();
		if (courts) cmatch.render_courts(courts,'public');
		if (next) cmatch.render_upcoming_matches(next);
		if (!checkIn) updateScroll();
		if (self) {
			const overlay = self.querySelector('.self_check_in_called_overlay');
			tablet.render(self);
			if (overlay && overlay.parentNode !== self) self.append(overlay);
		}
	}

	// Scroll the content only when it exceeds this screen's viewport.
	let scrollFrame, direction = 1, position = 0, resumeAt = 0, previousTime = 0;
	function scroll(time) {
		const maximum = main.scrollHeight - main.clientHeight;
		const speed = Number(curt?.upcoming_matches_animation_speed ?? 2);
		if (maximum <= 0 || !speed) {
			position = 0;
			direction = 1;
			main.scrollTop = 0;
			scrollFrame = null;
			return;
		}
		if (time >= resumeAt) {
			position += direction * speed * Math.min(time - previousTime, 50) * 0.06;
			if (position >= maximum || position <= 0) {
				position = Math.max(0, Math.min(maximum, position));
				direction = position === 0 ? 1 : -1;
				resumeAt = time + Number(curt.upcoming_matches_animation_pause) * 1000;
			}
			main.scrollTop = position;
		}
		previousTime = time;
		scrollFrame = requestAnimationFrame(scroll);
	}

	function updateScroll() {
		if (scrollFrame != null || !curt) return;
		previousTime = performance.now();
		resumeAt = previousTime + Number(curt.upcoming_matches_animation_pause) * 1000;
		scrollFrame = requestAnimationFrame(scroll);
	}
	if (!checkIn) {
		const resize = new ResizeObserver(updateScroll);
		for (const section of [main, courts, next]) if (section) resize.observe(section);
	}

	function connect() {
		socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/bup_v2','bts.hall.v2');
		socket.onopen = () => socket.send(JSON.stringify({type:'hall_init',key,view,profile:params.get('profile'),location:params.get('location'),location_id:params.get('location_id')}));
		socket.onmessage = event => {
			const message = JSON.parse(event.data);
			if (message.type === 'hall_state' || (ready && message.type === 'hall_delta')) {
				render(message.state,message.type === 'hall_state');
				main.inert = false;ready = true;reconnectDelay = 500;show('');
			} else if (ready && self && message.type === 'hall_called') tablet.called(message.match);
			else if (pending.has(message.rid)) {
				const done = pending.get(message.rid);
				pending.delete(message.rid);
				done(message.type === 'error' ? new Error(message.message) : null);
			}
		};
		socket.onclose = () => {
			main.inert = true;ready = false;
			for (const done of pending.values()) done(new Error('Verbindung unterbrochen'));
			pending.clear();
			show('Verbindung unterbrochen – wird erneut hergestellt …');
			setTimeout(connect,reconnectDelay);
			reconnectDelay = Math.min(8000,reconnectDelay * 2);
		};
	}
	connect();
})();
