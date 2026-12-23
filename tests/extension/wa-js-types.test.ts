import { describe, expectTypeOf, it } from 'vitest';
import type * as WA from '@wppconnect/wa-js';
import type { RawChat, WaEvent, WppLike } from '../../extension/src/page/wa-adapter';

// Type-level checks (Ruling 69): they hold only if `npm run typecheck` passes, which `npm run update-wajs` runs.
// They tie the slice of wa-js the adapter uses to wa-js's own type definitions, so a renamed function or event,
// or a changed payload, fails the typecheck after an update instead of failing silently in WhatsApp Web.
type Events = WA.ev.EventTypes;

describe('extension/wa-adapter against the wa-js types', () => {
  it('has real wa-js types to check against, not any', () => {
    expectTypeOf<Events>().not.toBeAny();
    expectTypeOf<typeof WA.conn>().not.toBeAny();
    expectTypeOf<typeof WA.chat>().not.toBeAny();
    expectTypeOf<typeof WA.on>().not.toBeAny();
  });

  it('subscribes only to events wa-js has', () => {
    expectTypeOf<WaEvent>().toExtend<keyof Events>();
  });

  it('reads the event payloads as wa-js types them', () => {
    expectTypeOf<Events['conn.stream_mode_changed']>().toExtend<string>();
    expectTypeOf<Events['conn.online']>().toEqualTypeOf<boolean>();
    expectTypeOf<Events['chat.msg_edited']>().toHaveProperty('msg');
    expectTypeOf<Events['chat.msg_revoke']>().toHaveProperty('refId');
    expectTypeOf<Events['chat.msg_revoke']>().toHaveProperty('from');
  });

  it('wa-js has every function and flag WppLike calls, with compatible signatures', () => {
    expectTypeOf<typeof WA.isFullReady>().toEqualTypeOf<WppLike['isFullReady']>();
    expectTypeOf<typeof WA.conn.isAuthenticated>().toExtend<WppLike['conn']['isAuthenticated']>();
    expectTypeOf<typeof WA.conn.getMyUserId>().toExtend<WppLike['conn']['getMyUserId']>();
    expectTypeOf<typeof WA.conn.getStreamData>().toExtend<WppLike['conn']['getStreamData']>();
    expectTypeOf<typeof WA.chat.list>().toExtend<WppLike['chat']['list']>();
    expectTypeOf<typeof WA.chat.getMessages>().toExtend<WppLike['chat']['getMessages']>();
    // wa-js's on() is generic over the event name, so this only shows it exists and takes a name and a listener;
    // the names themselves are checked against keyof EventTypes above.
    expectTypeOf<typeof WA.on>().toExtend<WppLike['on']>();
  });

  it('the chats wa-js lists carry what the adapter reads from them', () => {
    expectTypeOf<Awaited<ReturnType<typeof WA.chat.list>>[number]>().toExtend<RawChat>();
  });
});
