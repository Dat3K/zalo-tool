import { describe, expect, test } from 'bun:test';
import os from 'node:os';
import path from 'node:path';
import { ThreadType } from 'zca-js';
import { RateLimitSignalError } from '../src/errors';
import { RealZaloGateway, createZaloClient } from '../src/gateway';
import type { ZaloApiLike } from '../src/gateway';

interface FakeApiOptions {
  sendMessage?: (message: unknown, threadId: string, type: unknown) => Promise<unknown>;
  context?: unknown;
  friends?: unknown;
  findUser?: (phone: string) => Promise<unknown>;
  sendFriendRequest?: (msg: string, userId: string) => Promise<unknown>;
  fetchAccountInfo?: () => Promise<unknown>;
  logout?: () => Promise<unknown>;
}

function makeFakeApi(options: FakeApiOptions = {}) {
  const calls: { message: unknown; threadId: string; type: unknown }[] = [];
  const findUserCalls: string[] = [];
  const friendRequestCalls: { msg: string; userId: string }[] = [];
  const api = {
    sendMessage: async (message: unknown, threadId: string, type: unknown) => {
      calls.push({ message, threadId, type });
      if (options.sendMessage) return options.sendMessage(message, threadId, type);
      return { message: null, attachment: [] };
    },
    getContext: () =>
      options.context ?? {
        uid: 'own-uid',
        settings: {
          features: {
            sharefile: { max_file: 5, max_size_share_file_v3: 25, restricted_ext_file: ['exe', '.bat'] },
          },
        },
      },
    getAllFriends: async () => options.friends ?? [],
    findUser: async (phone: string) => {
      findUserCalls.push(phone);
      if (options.findUser) return options.findUser(phone);
      return null;
    },
    sendFriendRequest: async (msg: string, userId: string) => {
      friendRequestCalls.push({ msg, userId });
      if (options.sendFriendRequest) return options.sendFriendRequest(msg, userId);
      return '';
    },
    fetchAccountInfo: async () =>
      options.fetchAccountInfo
        ? options.fetchAccountInfo()
        : { profile: { userId: 'own-uid', displayName: 'Chủ Tài Khoản', zaloName: 'owner', avatar: 'https://a' } },
    logout: async () => {
      if (options.logout) return options.logout();
      return { status: true };
    },
  };
  return { gateway: new RealZaloGateway(api as unknown as ZaloApiLike), calls, findUserCalls, friendRequestCalls };
}

describe('createZaloClient', () => {
  test('constructs a zca-js client with our pure-JS metadata getter', () => {
    const zalo = createZaloClient();
    expect(typeof zalo.login).toBe('function');
    expect(typeof zalo.loginQR).toBe('function');
  });
});

describe('RealZaloGateway.sendText', () => {
  test('returns msgId and sends to the user thread', async () => {
    const { gateway, calls } = makeFakeApi({
      sendMessage: async () => ({ message: { msgId: 123 }, attachment: [] }),
    });
    await expect(gateway.sendText('uid-1', 'Xin chào')).resolves.toEqual({ msgIds: ['123'] });
    expect(calls).toEqual([{ message: { msg: 'Xin chào' }, threadId: 'uid-1', type: ThreadType.User }]);
  });

  test('throws RateLimitSignalError when Zalo returns no msgId', async () => {
    const { gateway } = makeFakeApi({ sendMessage: async () => ({ message: null, attachment: [] }) });
    await expect(gateway.sendText('uid-1', 'hi')).rejects.toBeInstanceOf(RateLimitSignalError);
  });
});

describe('RealZaloGateway.sendCaption', () => {
  test('uses one image with text as caption and passes forward-slash paths', async () => {
    const imagePath = path.join(os.tmpdir(), 'zalo-tool-test', 'photo.png');
    const expected = path.resolve(imagePath).replace(/\\/g, '/');
    const { gateway, calls } = makeFakeApi({
      sendMessage: async () => ({ message: null, attachment: [{ msgId: 456 }] }),
    });
    await expect(gateway.sendCaption('uid-1', 'Chào bạn', imagePath)).resolves.toEqual({ msgIds: ['456'] });
    expect(calls[0]?.message).toEqual({ msg: 'Chào bạn', attachments: [expected] });
  });

  test('throws when caption attachment has no msgId', async () => {
    const { gateway } = makeFakeApi({ sendMessage: async () => ({ message: null, attachment: [] }) });
    await expect(gateway.sendCaption('uid-1', 'Chào', 'C:\\tmp\\a.png')).rejects.toBeInstanceOf(RateLimitSignalError);
  });
});

describe('RealZaloGateway.sendAttachments', () => {
  test('sends attachments with empty text and checks every result', async () => {
    const first = path.join(os.tmpdir(), 'zalo-tool-test', 'a.pdf');
    const second = path.join(os.tmpdir(), 'zalo-tool-test', 'b.pdf');
    const { gateway, calls } = makeFakeApi({
      sendMessage: async () => ({
        message: null,
        attachment: [{ msgId: 10 }, { msgId: 11 }],
      }),
    });
    await expect(gateway.sendAttachments('uid-1', [first, second])).resolves.toEqual({ msgIds: ['10', '11'] });
    expect(calls[0]?.message).toEqual({
      msg: '',
      attachments: [first, second].map((item) => path.resolve(item).replace(/\\/g, '/')),
    });
  });

  test('throws when attachment count or msgId is missing', async () => {
    const { gateway: shortGateway } = makeFakeApi({
      sendMessage: async () => ({ message: null, attachment: [{ msgId: 10 }] }),
    });
    await expect(shortGateway.sendAttachments('uid-1', ['a.pdf', 'b.pdf'])).rejects.toBeInstanceOf(
      RateLimitSignalError,
    );

    const { gateway: missingIdGateway } = makeFakeApi({
      sendMessage: async () => ({ message: null, attachment: [{ msgId: 0 }] }),
    });
    await expect(missingIdGateway.sendAttachments('uid-1', ['a.pdf'])).rejects.toBeInstanceOf(RateLimitSignalError);
  });
});

describe('RealZaloGateway.findUser and sendFriendRequest', () => {
  test('findUser maps UserBasic fields and returns null when Zalo returns no user', async () => {
    const { gateway, findUserCalls } = makeFakeApi({
      findUser: async (phone) => {
        if (phone === '0900000001') {
          return {
            avatar: '',
            cover: '',
            status: '',
            gender: 0,
            dob: 0,
            sdob: '',
            globalId: '',
            bizPkg: {},
            uid: 'u-stranger',
            zalo_name: 'stranger.zalo',
            display_name: 'Người Lạ',
          };
        }
        return null;
      },
    });
    await expect(gateway.findUser('0900000001')).resolves.toEqual({
      userId: 'u-stranger',
      displayName: 'Người Lạ',
      zaloName: 'stranger.zalo',
      phoneNumber: '',
    });
    await expect(gateway.findUser('0900000002')).resolves.toBeNull();
    expect(findUserCalls).toEqual(['0900000001', '0900000002']);
  });

  test('sendFriendRequest forwards message and uid to zca-js', async () => {
    const { gateway, friendRequestCalls } = makeFakeApi();
    await expect(gateway.sendFriendRequest('u-stranger', 'Chào bạn, kết bạn nhé')).resolves.toBeUndefined();
    expect(friendRequestCalls).toEqual([{ msg: 'Chào bạn, kết bạn nhé', userId: 'u-stranger' }]);
  });
});

describe('RealZaloGateway account helpers', () => {
  test('maps sharefile limits and friend list', async () => {
    const { gateway } = makeFakeApi({
      friends: [
        { userId: 'u1', displayName: 'An', zaloName: 'an', phoneNumber: '0900000001' },
        { userId: '', displayName: 'Invalid' },
      ],
    });
    expect(gateway.getSharefileLimits()).toEqual({
      maxFile: 5,
      maxSizeMb: 25,
      restrictedExt: ['exe', '.bat'],
    });
    await expect(gateway.getAllFriends()).resolves.toEqual([
      { userId: 'u1', displayName: 'An', zaloName: 'an', phoneNumber: '0900000001' },
    ]);
  });

  test('fetchAccountInfo uses profile name and falls back to uid on error', async () => {
    const { gateway } = makeFakeApi();
    await expect(gateway.fetchAccountInfo()).resolves.toEqual({
      uid: 'own-uid',
      name: 'Chủ Tài Khoản',
      avatar: 'https://a',
    });

    const { gateway: failing } = makeFakeApi({
      fetchAccountInfo: async () => {
        throw new Error('profile unavailable');
      },
    });
    await expect(failing.fetchAccountInfo()).resolves.toEqual({ uid: 'own-uid', name: 'own-uid', avatar: null });
  });

  test('logout swallows remote errors', async () => {
    const { gateway } = makeFakeApi({
      logout: async () => {
        throw new Error('network down');
      },
    });
    await expect(gateway.logout()).resolves.toBeUndefined();
  });
});
