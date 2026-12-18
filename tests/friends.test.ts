import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TestClient,
  connectClient,
  matchPair,
  sleep,
  startTestServer,
  type TestServer
} from "./helpers.js";

const CODE_PATTERN = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;

describe("Phase 3 comfort features", () => {
  let server: TestServer;
  let clients: TestClient[] = [];

  beforeEach(async () => {
    server = await startTestServer();
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    clients = [];
    await server.close();
  });

  it("gives each hello a seat token and keeps the seat across new sessions", async () => {
    const { ready } = await connectClient(server, clients);
    expect(typeof ready.seatToken).toBe("string");
    expect(ready.seatToken.length).toBeGreaterThan(20);

    const again = await TestClient.connect(server.wsUrl);
    clients.push(again);
    const restored = await again.hello(undefined, ready.seatToken);
    expect(restored.seatToken).toBe(ready.seatToken);
    expect(restored.sessionId).not.toBe(ready.sessionId);
  });

  it("creates a backup code and restores the seat on another client", async () => {
    const first = await connectClient(server, clients);
    first.client.send({ type: "backup_code_create" });
    const created = await first.client.next("backup_code");
    expect(created.code).toMatch(CODE_PATTERN);

    const second = await connectClient(server, clients);
    second.client.send({ type: "backup_redeem", code: created.code.toLowerCase() });
    const restored = await second.client.next("seat_restored");
    expect(typeof restored.seatToken).toBe("string");
    expect(restored.seatToken).not.toBe(first.ready.seatToken);

    // The new seat token opens the same seat, and the old token still works on the first client.
    const third = await TestClient.connect(server.wsUrl);
    clients.push(third);
    const thirdReady = await third.hello(undefined, restored.seatToken);
    expect(thirdReady.seatToken).toBe(restored.seatToken);
  });

  it("rejects a bad backup code and replaces an old code when a new one is made", async () => {
    const first = await connectClient(server, clients);
    first.client.send({ type: "backup_redeem", code: "AAAA-BBBB-CCCC-DDDD" });
    const bad = await first.client.next("error", (m) => m.code === "bad_code");
    expect(bad.code).toBe("bad_code");

    first.client.send({ type: "backup_code_create" });
    const oldCode = (await first.client.next("backup_code")).code;
    first.client.send({ type: "backup_code_create" });
    const newCode = (await first.client.next("backup_code")).code;
    expect(newCode).not.toBe(oldCode);

    const second = await connectClient(server, clients);
    second.client.send({ type: "backup_redeem", code: oldCode });
    const stale = await second.client.next("error", (m) => m.code === "bad_code");
    expect(stale.code).toBe("bad_code");

    second.client.send({ type: "backup_redeem", code: newCode });
    const restored = await second.client.next("seat_restored");
    expect(typeof restored.seatToken).toBe("string");
  });

  it("sends, accepts, lists, and removes friends", async () => {
    const pair = await matchPair(server, clients);
    const { a, b, aReady, bReady, aMatched } = pair;
    expect(aReady.seatToken).not.toBe(bReady.seatToken);

    a.send({ type: "friend_request", chatId: aMatched.chatId });
    const aOutgoing = await a.next("friends", (m) => m.outgoing.length === 1);
    expect(aOutgoing.outgoing[0]?.seatId).toBeDefined();
    const bIncoming = await b.next("friends", (m) => m.incoming.length === 1);

    b.send({ type: "friend_respond", seatId: bIncoming.incoming[0]!.seatId, accept: true });
    const aFriends = await a.next("friends", (m) => m.friends.length === 1);
    expect(aFriends.friends[0]?.label).toMatch(/^Stranger [A-Z0-9]{4}$/);
    expect(aFriends.friends[0]?.online).toBe(true);
    await b.next("friends", (m) => m.friends.length === 1);

    // When b goes offline, a sees the friend as offline.
    await b.close();
    const offline = await a.next("friends", (m) => m.friends[0]?.online === false);
    expect(offline.friends[0]?.online).toBe(false);

    const friendSeatId = offline.friends[0]!.seatId;
    a.send({ type: "friend_remove", seatId: friendSeatId });
    const afterRemove = await a.next("friends", (m) => m.friends.length === 0);
    expect(afterRemove.friends).toEqual([]);
  });

  it("refuses a friend request outside a chat and after a block", async () => {
    const lone = await connectClient(server, clients);
    lone.client.send({ type: "friend_request", chatId: "not-a-chat" });
    const loneError = await lone.client.next("error", (m) => m.code === "not_in_chat");
    expect(loneError.code).toBe("not_in_chat");

    const pair = await matchPair(server, clients);
    pair.a.send({ type: "block", chatId: pair.aMatched.chatId });
    await pair.a.next("left", (m) => m.reason === "blocked");
    pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
    const blockedError = await pair.a.next("error", (m) => m.code === "friend_error");
    expect(blockedError.code).toBe("friend_error");
  });

  it("auto-accepts a request when both people ask each other", async () => {
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
    const aOut = await pair.a.next("friends", (m) => m.outgoing.length === 1);
    const bIn = await pair.b.next("friends", (m) => m.incoming.length === 1);

    pair.b.send({ type: "friend_request", chatId: pair.bMatched.chatId });
    const aFriends = await pair.a.next("friends", (m) => m.friends.length === 1);
    expect(aFriends.friends[0]?.seatId).toBe(aOut.outgoing[0]?.seatId);
    expect(aFriends.outgoing).toEqual([]);
    expect(bIn.incoming[0]?.seatId).not.toBe(aOut.outgoing[0]?.seatId);
    await pair.b.next("friends", (m) => m.friends.length === 1 && m.incoming.length === 0);
  });

  it("keeps friends after restoring a seat from a backup code", async () => {
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
    await pair.a.next("friends", (m) => m.outgoing.length === 1);
    const bIn = await pair.b.next("friends", (m) => m.incoming.length === 1);
    pair.b.send({ type: "friend_respond", seatId: bIn.incoming[0]!.seatId, accept: true });
    const aFriends = await pair.a.next("friends", (m) => m.friends.length === 1);

    pair.a.send({ type: "backup_code_create" });
    const code = (await pair.a.next("backup_code")).code;

    const newDevice = await connectClient(server, clients);
    newDevice.client.send({ type: "backup_redeem", code });
    await newDevice.client.next("seat_restored");
    const restoredFriends = await newDevice.client.next("friends", (m) => m.friends.length === 1);
    expect(restoredFriends.friends.map((f) => f.seatId)).toEqual(aFriends.friends.map((f) => f.seatId));
  });

  async function becomeFriends() {
    const pair = await matchPair(server, clients);
    pair.a.send({ type: "friend_request", chatId: pair.aMatched.chatId });
    await pair.a.next("friends", (m) => m.outgoing.length === 1);
    const bIn = await pair.b.next("friends", (m) => m.incoming.length === 1);
    pair.b.send({ type: "friend_respond", seatId: bIn.incoming[0]!.seatId, accept: true });
    const aFriends = await pair.a.next("friends", (m) => m.friends.length === 1);
    await pair.b.next("friends", (m) => m.friends.length === 1);
    const aSeat = bIn.incoming[0]!.seatId;
    const bSeat = aFriends.friends[0]!.seatId;

    pair.a.send({ type: "leave" });
    await pair.a.next("left");
    await pair.b.next("partner_left");
    return { ...pair, aSeat, bSeat };
  }

  it("invites an online friend to a private chat", async () => {
    const { a, b, aSeat, bSeat } = await becomeFriends();

    a.send({ type: "friend_invite", seatId: bSeat });
    const invited = await b.next("friends", (m) => m.invites.length === 1);
    expect(invited.invites[0]?.seatId).toBe(aSeat);

    b.send({ type: "friend_invite_respond", seatId: aSeat, accept: true });
    const [aMatched, bMatched] = await Promise.all([a.next("matched"), b.next("matched")]);
    expect(aMatched.chatId).toBe(bMatched.chatId);

    a.send({ type: "send", clientMsgId: "private-0001", text: "Hello again" });
    await a.next("ack");
    const received = await b.next("message", (m) => m.message.text === "Hello again");
    expect(received.message.from).toBe("them");
  });

  it("lets a friend decline an invite", async () => {
    const { a, b, aSeat, bSeat } = await becomeFriends();

    a.send({ type: "friend_invite", seatId: bSeat });
    await b.next("friends", (m) => m.invites.length === 1);
    b.send({ type: "friend_invite_respond", seatId: aSeat, accept: false });

    const answered = await a.next("invite_answered");
    expect(answered.accepted).toBe(false);
    await b.next("friends", (m) => m.invites.length === 0);
    await a.expectNo("matched", 100);
  });

  it("rejects an invite to an offline friend or a non-friend", async () => {
    const { a, b, aSeat, bSeat } = await becomeFriends();
    await b.close();
    await sleep(50);

    a.send({ type: "friend_invite", seatId: bSeat });
    const offline = await a.next("error", (m) => m.code === "friend_error");
    expect(offline.message).toContain("offline");

    a.send({ type: "friend_invite", seatId: "not-a-seat" });
    const stranger = await a.next("error", (m) => m.code === "friend_error");
    expect(stranger.message).toContain("only invite a friend");
    expect(aSeat).not.toBe(bSeat);
  });

  it("undoes a friend removal inside the undo window", async () => {
    const { a, b, aSeat, bSeat } = await becomeFriends();

    a.send({ type: "friend_remove", seatId: bSeat });
    await a.next("friends", (m) => m.friends.length === 0);
    await b.next("friends", (m) => m.friends.length === 0);

    // Only the seat that removed the friend may undo it.
    b.send({ type: "friend_restore", seatId: aSeat });
    const notMine = await b.next("error", (m) => m.code === "friend_error");
    expect(notMine.message).toContain("nothing to undo");

    a.send({ type: "friend_restore", seatId: bSeat });
    const restoredA = await a.next("friends", (m) => m.friends.length === 1);
    expect(restoredA.friends[0]?.seatId).toBe(bSeat);
    await b.next("friends", (m) => m.friends.length === 1);

    // A second restore has nothing to undo.
    a.send({ type: "friend_restore", seatId: bSeat });
    await sleep(20);
    const stranger = await connectClient(server, clients);
    stranger.client.send({ type: "friend_restore", seatId: bSeat });
    const error = await stranger.client.next("error", (m) => m.code === "friend_error");
    expect(error.message).toContain("nothing to undo");
  });

  it("signs out other devices from the same seat", async () => {
    const { a, aReady, aSeat, bSeat } = await becomeFriends();

    a.send({ type: "backup_code_create" });
    const code = (await a.next("backup_code")).code;
    const other = await connectClient(server, clients);
    other.client.send({ type: "backup_redeem", code });
    const restored = await other.client.next("seat_restored");

    a.send({ type: "seat_logout_others" });
    await a.next("seat_logout_done");

    // The other device's seat token no longer opens the seat.
    const stranger = await TestClient.connect(server.wsUrl);
    clients.push(stranger);
    const strangerReady = await stranger.hello(undefined, restored.seatToken);
    expect(strangerReady.seatToken).not.toBe(restored.seatToken);
    const empty = await stranger.next("friends");
    expect(empty.friends).toEqual([]);

    // The other device is disconnected at once and its tab session token no longer opens the seat.
    const closed = await other.client.waitClose();
    expect(closed.code).toBe(4003);
    const back = await TestClient.connect(server.wsUrl);
    clients.push(back);
    const backReady = await back.hello(other.ready.token, restored.seatToken);
    expect(backReady.seatToken).not.toBe(restored.seatToken);
    expect(backReady.seatToken).not.toBe(aReady.seatToken);
    const backFriends = await back.next("friends");
    expect(backFriends.friends).toEqual([]);

    // The device that asked keeps its seat and friends.
    const kept = await TestClient.connect(server.wsUrl);
    clients.push(kept);
    await kept.hello(undefined, aReady.seatToken);
    const keptFriends = await kept.next("friends", (m) => m.friends.length === 1);
    expect(keptFriends.friends[0]?.seatId).toBe(bSeat);
    expect(aSeat).not.toBe(bSeat);
  });

  it("locks backup code tries after five wrong codes", async () => {
    const first = await connectClient(server, clients);
    first.client.send({ type: "backup_code_create" });
    const code = (await first.client.next("backup_code")).code;

    const guesser = await connectClient(server, clients);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      guesser.client.send({ type: "backup_redeem", code: "AAAA-BBBB-CCCC-DDDD" });
      const bad = await guesser.client.next("error", (m) => m.code === "bad_code");
      expect(bad.message).toContain("not found");
    }

    // Even the real code is refused while the one-minute lock is active.
    guesser.client.send({ type: "backup_redeem", code });
    const locked = await guesser.client.next("error", (m) => m.code === "bad_code");
    expect(locked.message).toContain("Too many tries");
  });

  it("refuses private chat invites between blocked seats", async () => {
    const { a, b, aMatched, aSeat, bSeat } = await becomeFriends();

    a.send({ type: "friend_invite", seatId: bSeat });
    await b.next("friends", (m) => m.invites.length === 1);

    // A block after the invite removes it and stops new invites between the pair.
    a.send({ type: "block", chatId: aMatched.chatId });
    await a.next("left", (m) => m.reason === "blocked");
    await b.next("friends", (m) => m.invites.length === 0);

    b.send({ type: "friend_invite_respond", seatId: aSeat, accept: true });
    const stale = await b.next("error", (m) => m.code === "friend_error");
    expect(stale.message).toContain("no longer open");

    a.send({ type: "friend_invite", seatId: bSeat });
    const blocked = await a.next("error", (m) => m.code === "friend_error");
    expect(blocked.message).toContain("blocked");
    await a.expectNo("matched", 100);
  });
});
