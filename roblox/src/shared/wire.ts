// Упаковка снапшота в buffer и доступ к RemoteEvent'ам. Только Roblox (в vitest не исполняется).

import { NET } from "./protocol";

const HEADER_BYTES = 8;
const ROW_BYTES = 12;
const TOWER_BYTES = 8;

/**
 * Пакет снапшота: u32 seq, u16 число юнитов, u16 число стреляющих башен; затем на юнита
 * u32 id, u16 x, u16 y, u8 hp, u8 флаги, i8 dx цели, i8 dy цели; затем на башню
 * u32 id, u16 x цели, u16 y цели. `rows` — плоские строки по NET.unitRowSize,
 * `towers` — по NET.towerRowSize (передаются только с первым пакетом снапшота).
 */
export function packUnitRows(seq: number, rows: number[], firstUnit: number, count: number, towers: number[]): buffer {
	const towerCount = towers.size() / NET.towerRowSize;
	const buf = buffer.create(HEADER_BYTES + count * ROW_BYTES + towerCount * TOWER_BYTES);
	buffer.writeu32(buf, 0, seq);
	buffer.writeu16(buf, 4, count);
	buffer.writeu16(buf, 6, towerCount);
	let offset = HEADER_BYTES;
	for (let i = 0; i < count; i++) {
		const base = (firstUnit + i) * NET.unitRowSize;
		buffer.writeu32(buf, offset, rows[base]);
		buffer.writeu16(buf, offset + 4, rows[base + 1]);
		buffer.writeu16(buf, offset + 6, rows[base + 2]);
		buffer.writeu8(buf, offset + 8, rows[base + 3]);
		buffer.writeu8(buf, offset + 9, rows[base + 4]);
		buffer.writei8(buf, offset + 10, rows[base + 5]);
		buffer.writei8(buf, offset + 11, rows[base + 6]);
		offset += ROW_BYTES;
	}
	for (let i = 0; i < towerCount; i++) {
		const base = i * NET.towerRowSize;
		buffer.writeu32(buf, offset, towers[base]);
		buffer.writeu16(buf, offset + 4, towers[base + 1]);
		buffer.writeu16(buf, offset + 6, towers[base + 2]);
		offset += TOWER_BYTES;
	}
	return buf;
}

/** Разобрать пакет в `out` и `towersOut` (очищаются). Возвращает seq или -1, если пакет битый. */
export function unpackUnitRows(buf: buffer, out: number[], towersOut: number[]): number {
	out.clear();
	towersOut.clear();
	const size = buffer.len(buf);
	if (size < HEADER_BYTES) return -1;
	const seq = buffer.readu32(buf, 0);
	const count = buffer.readu16(buf, 4);
	const towerCount = buffer.readu16(buf, 6);
	if (size !== HEADER_BYTES + count * ROW_BYTES + towerCount * TOWER_BYTES) return -1;
	let offset = HEADER_BYTES;
	for (let i = 0; i < count; i++) {
		out.push(buffer.readu32(buf, offset));
		out.push(buffer.readu16(buf, offset + 4));
		out.push(buffer.readu16(buf, offset + 6));
		out.push(buffer.readu8(buf, offset + 8));
		out.push(buffer.readu8(buf, offset + 9));
		out.push(buffer.readi8(buf, offset + 10));
		out.push(buffer.readi8(buf, offset + 11));
		offset += ROW_BYTES;
	}
	for (let i = 0; i < towerCount; i++) {
		towersOut.push(buffer.readu32(buf, offset));
		towersOut.push(buffer.readu16(buf, offset + 4));
		towersOut.push(buffer.readu16(buf, offset + 6));
		offset += TOWER_BYTES;
	}
	return seq;
}

export interface Remotes {
	command: RemoteEvent;
	state: RemoteEvent;
	snapshot: UnreliableRemoteEvent;
}

/** Сервер: создать папку с событиями в ReplicatedStorage. */
export function createRemotes(): Remotes {
	const folder = new Instance("Folder");
	folder.Name = NET.remotesFolder;
	const command = new Instance("RemoteEvent");
	command.Name = NET.commandRemote;
	command.Parent = folder;
	const state = new Instance("RemoteEvent");
	state.Name = NET.stateRemote;
	state.Parent = folder;
	const snapshot = new Instance("UnreliableRemoteEvent");
	snapshot.Name = NET.snapshotRemote;
	snapshot.Parent = folder;
	folder.Parent = game.GetService("ReplicatedStorage");
	return { command, state, snapshot };
}

/** Клиент: дождаться событий, созданных сервером. */
export function waitForRemotes(): Remotes {
	const folder = game.GetService("ReplicatedStorage").WaitForChild(NET.remotesFolder);
	return {
		command: folder.WaitForChild(NET.commandRemote) as RemoteEvent,
		state: folder.WaitForChild(NET.stateRemote) as RemoteEvent,
		snapshot: folder.WaitForChild(NET.snapshotRemote) as UnreliableRemoteEvent,
	};
}

/** Байты (числа 0..255) → buffer для отправки одним значением. */
export function bytesToBuffer(bytes: readonly number[]): buffer {
	const buf = buffer.create(bytes.size());
	for (let i = 0; i < bytes.size(); i++) buffer.writeu8(buf, i, bytes[i]);
	return buf;
}

export function bufferToBytes(buf: buffer): number[] {
	const bytes: number[] = [];
	for (let i = 0; i < buffer.len(buf); i++) bytes.push(buffer.readu8(buf, i));
	return bytes;
}
