/* global createRegistrationTablet */
'use strict';

(() => {
	const params = new URLSearchParams(location.search);
	const key = params.get('tournament') || 'default';
	const container = document.querySelector('.registration_check_container');
	const notice = document.getElementById('registration-connection');
	const pending = new Map();
	let socket, version, state, model, ready = false, sequence = 0;
	const view = createRegistrationTablet(() => model, send, error => show(error.message));

	function show(text) {
		notice.textContent = text;
		notice.hidden = !text;
	}

	function redraw() {
		const search = container.querySelector('.registration_search');
		const filter = search?.value;
		const focus = document.activeElement;
		const drafts = [];
		for (const input of container.querySelectorAll('textarea')) {
			// A confirmed submission must not reopen an editor on the next delta.
			if (input.disabled || input.closest('[hidden]') || (!input.value && input !== focus)) continue;
			drafts.push({id:input.id,player:input.closest('[data-registration-status-key]')?.dataset.registrationStatusKey,
				value:input.value,focused:input === focus,start:input.selectionStart,end:input.selectionEnd});
		}
		model = {key,tabletHasLists:state.meta.hasLists,btp_enabled:state.meta.btp,
			events:{events:state.meta.order.map(id=>state.events[id])},
			registration_open_events:Object.fromEntries(state.meta.order.map(id=>[id,true])),
			tabletStatuses:{...state.statuses},tabletOtherPresent:state.otherPresent,
			registration_player_comments:structuredClone(state.players),registration_stage_comments:structuredClone(state.disciplines)};
		container.replaceChildren();
		view.render_registration_check(container);
		const nextSearch = container.querySelector('.registration_search');
		if (nextSearch && filter) {
			nextSearch.value = filter;
			nextSearch.dispatchEvent(new Event('input'));
		}
		if (search && focus === search) nextSearch?.focus({preventScroll:true});
		for (const draft of drafts) {
			const row = draft.player && container.querySelector('[data-registration-status-key="'+CSS.escape(draft.player)+'"]');
			const input = row ? row.querySelector('textarea') : document.getElementById(draft.id);
			if (!input) continue;
			row?.querySelector('.registration_comment_toggle')?.click();
			input.value = draft.value;
			input.dispatchEvent(new Event('input'));
			if (draft.focused) {
				input.focus({preventScroll:true});
				input.setSelectionRange(draft.start,draft.end);
			}
		}
	}

	function messageId() {
		// randomUUID is restricted to HTTPS. getRandomValues also works on local HTTP.
		return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() :
			'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
				const n = crypto.getRandomValues(new Uint8Array(1))[0] & 15;
				return (c === 'x' ? n : (n & 3) | 8).toString(16);
			});
	}

	function send(message,done) {
		if (!ready) return done(new Error('Verbindung unterbrochen.'));
		const rid = message.append ? messageId() : ++sequence;
		const action = message.type.slice('registration_'.length);
		const wire = {type:'registration_action',rid,action,key:message.key};
		if (action === 'player_status') wire.status = message.status;
		else if (action.endsWith('_read')) wire.slot = message.slot;
		else wire.text = message.comment;
		pending.set(rid,{wire,done});
		socket.send(JSON.stringify(wire));
	}

	function connect() {
		socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://')+location.host+'/ws/bup_v2','bts.registration.v2');
		socket.onopen = () => socket.send(JSON.stringify({type:'registration_init',key,discipline:params.get('discipline'),version}));
		socket.onmessage = event => {
			const msg = JSON.parse(event.data);
			if (msg.type === 'registration_state') {
				if (msg.state) state = msg.state;
				for (const [path,value] of msg.patch || []) {
					const target = path.slice(0,-1).reduce((obj,part)=>obj[part],state);
					if (value === undefined) delete target[path.at(-1)];
					else target[path.at(-1)] = value;
				}
				version = msg.version;
				if (ready && msg.patch?.every(([[bucket]]) => bucket === 'statuses' || bucket === 'otherPresent')) {
					model.tabletStatuses = {...state.statuses};
					model.tabletOtherPresent = state.otherPresent;
					view.updateAttendance(new Map(msg.patch.filter(([[bucket]]) => bucket === 'statuses')
						.map(([[,player],value]) => [player,value || ''])));
				} else {
					redraw();
				}
				if (!ready) {
					ready = true;
					container.inert = false;
					show('');
					for (const {wire} of pending.values()) socket.send(JSON.stringify(wire));
				}
				return;
			}
			const request = pending.get(msg.rid);
			if (!request) return;
			pending.delete(msg.rid);
			if (msg.type === 'error') {
				request.done(new Error(msg.message));
				redraw();
			} else {
				request.done(null,{key:request.wire.key,slot:msg.slot,comment:{comment:request.wire.text,updated_at:msg.updated_at,read:false}});
			}
		};
		socket.onclose = () => {
			ready = false;
			container.inert = true;
			for (const [rid,{wire,done}] of pending) {
				if (wire.text !== undefined) continue; // An append can safely replay its durable message ID.
				pending.delete(rid);
				done(new Error('Verbindung unterbrochen.'));
			}
			show('Verbindung unterbrochen. Anmeldung wird abgeglichen …');
			setTimeout(connect,1000);
		};
	}
	connect();
})();
