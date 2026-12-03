import {
  COPY_BUTTON_TEXT,
  GREEN_API_TIMEOUT_MS,
  sendFailureKind,
  sendGreenApiMessage,
  WhatsappSendError,
  type FetchFunction,
} from './green-api-client.js';

const CREDENTIALS = {
  instanceId: '7103123456',
  token: 'd75b3a66374942c5b3c019c698abc2067e151558acbd412345',
};
const PHONE = '+22376000000';
const TEXT = 'Ikasso : votre code est 123456';

function fakeFetch(
  respond: () => Promise<Response>,
): FetchFunction & ReturnType<typeof vi.fn> {
  return vi.fn(respond) as unknown as FetchFunction & ReturnType<typeof vi.fn>;
}

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

/** The rejection, to check its message never carries a secret. */
async function failure(fetchFn: FetchFunction): Promise<WhatsappSendError> {
  const error = await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn)
    .then(() => undefined)
    .catch((rejected: unknown) => rejected);
  expect(error).toBeInstanceOf(WhatsappSendError);
  const sendError = error as WhatsappSendError;
  for (const secret of [
    CREDENTIALS.token,
    'api.greenapi.com',
    'waInstance',
    PHONE,
    '22376000000',
    TEXT,
    '123456',
  ]) {
    expect(sendError.message).not.toContain(secret);
  }
  return sendError;
}

describe('sendGreenApiMessage', () => {
  it('posts the text to the instance host, chatId without +', async () => {
    const fetchFn = fakeFetch(() =>
      json(200, { idMessage: 'BAE5F4886F6F2D05' }),
    );

    await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://7103.api.greenapi.com/waInstance7103123456/sendMessage/${CREDENTIALS.token}`,
    );
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({
      chatId: '22376000000@c.us',
      message: TEXT,
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([401, 403, 429, 466, 500])(
    'rejects HTTP %i with the status only',
    async (status) => {
      const error = await failure(
        fakeFetch(() =>
          json(status, { message: `token ${CREDENTIALS.token}` }),
        ),
      );

      expect(error.message).toBe(`Green API send failed (HTTP ${status})`);
      expect(error.reason).toBe(`HTTP ${status}`);
      expect(error.name).toBe('WhatsappSendError');
    },
  );

  it('rejects a timeout', async () => {
    const error = await failure(
      fakeFetch(() =>
        Promise.reject(
          new DOMException(
            'The operation was aborted due to timeout',
            'TimeoutError',
          ),
        ),
      ),
    );

    expect(error.reason).toBe('timeout');
  });

  it('rejects a network error, whose message names the URL, as "network"', async () => {
    const error = await failure(
      fakeFetch(() =>
        Promise.reject(
          new TypeError(
            `fetch failed: https://7103.api.greenapi.com/waInstance7103123456/sendMessage/${CREDENTIALS.token}`,
          ),
        ),
      ),
    );

    expect(error.reason).toBe('network');
  });

  it.each([
    ['a 200 without idMessage', () => json(200, { ok: true })],
    ['a 200 with an empty idMessage', () => json(200, { idMessage: '' })],
    ['a 200 with null', () => json(200, null)],
    [
      'a 200 that is not JSON',
      () => Promise.resolve(new Response('<html>oops</html>', { status: 200 })),
    ],
  ])('rejects %s as a bad response', async (_label, respond) => {
    const error = await failure(fakeFetch(respond));

    expect(error.reason).toBe('bad response');
  });
});

describe('sendGreenApiMessage limits (F-98, redirects)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('waits 10 seconds at most', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchFn = fakeFetch(() => json(200, { idMessage: 'id' }));

    await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn);

    expect(GREEN_API_TIMEOUT_MS).toBe(10_000);
    expect(timeout).toHaveBeenCalledWith(10_000);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBe(timeout.mock.results[0].value);
  });

  it('refuses to follow a redirect', async () => {
    const fetchFn = fakeFetch(() => json(200, { idMessage: 'id' }));

    await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn);

    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(init.redirect).toBe('error');
  });

  it('counts a redirect, which fetch rejects, as a network failure', async () => {
    const error = await failure(
      fakeFetch(() =>
        Promise.reject(new TypeError('fetch failed: unexpected redirect')),
      ),
    );

    expect(error.reason).toBe('network');
  });
});

describe('sendFailureKind (F-97)', () => {
  it('gives the Green API cause, which holds no secret', () => {
    expect(sendFailureKind(new WhatsappSendError('HTTP 466'))).toBe(
      'WhatsappSendError (HTTP 466)',
    );
  });

  it('gives only the name of any other error, never its message', () => {
    const error = new Error(`Ikasso : votre code est 123456 for ${PHONE}`);
    error.name = 'NoProviderConfiguredError';

    expect(sendFailureKind(error)).toBe('NoProviderConfiguredError');
  });

  it('describes a non-error value without its content', () => {
    expect(sendFailureKind(`${CREDENTIALS.token}`)).toBe('unknown error');
  });
});

describe('sendGreenApiMessage: numbers of the numbering-switch countries', () => {
  const CI_PHONE = '+2250707020304';
  const BJ_PHONE = '+2290154329703';

  /** Answers checkWhatsapp from `accounts`, sendMessage with an id. */
  function greenApi(accounts: string[]) {
    return fakeFetch(() =>
      Promise.reject(new Error('unused')),
    ).mockImplementation((url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as {
        phoneNumber?: number;
      };
      return url.includes('/checkWhatsapp/')
        ? json(200, {
            existsWhatsapp: accounts.includes(String(body.phoneNumber)),
          })
        : json(200, { idMessage: 'BAE5F4886F6F2D05' });
    });
  }

  const calls = (fetchFn: ReturnType<typeof greenApi>) =>
    (fetchFn.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
      method: url.split('/').at(-2),
      body: JSON.parse(init.body as string) as unknown,
      init,
    }));

  async function sendError(fetchFn: FetchFunction, phone = CI_PHONE) {
    const error = await sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn)
      .then(() => undefined)
      .catch((rejected: unknown) => rejected);
    expect(error).toBeInstanceOf(WhatsappSendError);
    const failed = error as WhatsappSendError;
    for (const secret of [
      CREDENTIALS.token,
      'waInstance',
      '0707020304',
      TEXT,
    ]) {
      expect(failed.message).not.toContain(secret);
    }
    return failed;
  }

  it('sends to the new ID when it has an account (one check)', async () => {
    const fetchFn = greenApi(['2250707020304']);

    await sendGreenApiMessage(CREDENTIALS, CI_PHONE, TEXT, fetchFn);

    expect(
      calls(fetchFn).map(({ method, body }) => ({ method, body })),
    ).toEqual([
      { method: 'checkWhatsapp', body: { phoneNumber: 2250707020304 } },
      {
        method: 'sendMessage',
        body: { chatId: '2250707020304@c.us', message: TEXT },
      },
    ]);
    expect(fetchFn.mock.calls[0][0]).toBe(
      `https://7103.api.greenapi.com/waInstance7103123456/checkWhatsapp/${CREDENTIALS.token}`,
    );
  });

  it.each([
    ['Ivorian', CI_PHONE, 22507020304, '22507020304@c.us'],
    ['Beninese', BJ_PHONE, 22954329703, '22954329703@c.us'],
  ])(
    'sends a %s number to its pre-switch ID when only that one exists',
    async (_label, phone, oldNumber, chatId) => {
      const fetchFn = greenApi([String(oldNumber)]);

      await sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn);

      const made = calls(fetchFn);
      expect(made.map(({ method }) => method)).toEqual([
        'checkWhatsapp',
        'checkWhatsapp',
        'sendMessage',
      ]);
      expect(made[1].body).toEqual({ phoneNumber: oldNumber });
      expect(made[2].body).toEqual({ chatId, message: TEXT });
    },
  );

  it('sends nothing when neither ID has an account', async () => {
    const fetchFn = greenApi([]);

    const error = await sendError(fetchFn);

    expect(error.reason).toBe('no WhatsApp account');
    expect(calls(fetchFn).map(({ method }) => method)).toEqual([
      'checkWhatsapp',
      'checkWhatsapp',
    ]);
  });

  describe('Cameroonian 9-digit numbers (+237, 2014 switch)', () => {
    const CM_MOBILE = '+237677123456';

    it('sends to the new ID when it has an account (one check)', async () => {
      const fetchFn = greenApi(['237677123456']);

      await sendGreenApiMessage(CREDENTIALS, CM_MOBILE, TEXT, fetchFn);

      expect(
        calls(fetchFn).map(({ method, body }) => ({ method, body })),
      ).toEqual([
        { method: 'checkWhatsapp', body: { phoneNumber: 237677123456 } },
        {
          method: 'sendMessage',
          body: { chatId: '237677123456@c.us', message: TEXT },
        },
      ]);
    });

    it.each([
      ['an MTN 67x', CM_MOBILE, 23777123456, '23777123456@c.us'],
      ['an Orange 69x', '+237699123456', 23799123456, '23799123456@c.us'],
      ['a 65x', '+237655123456', 23755123456, '23755123456@c.us'],
    ])(
      'sends an old mobile (%s) to its pre-switch ID, without the 6, when only that one exists',
      async (_label, phone, oldNumber, chatId) => {
        const fetchFn = greenApi([String(oldNumber)]);

        await sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn);

        const made = calls(fetchFn);
        expect(made.map(({ method }) => method)).toEqual([
          'checkWhatsapp',
          'checkWhatsapp',
          'sendMessage',
        ]);
        expect(made[1].body).toEqual({ phoneNumber: oldNumber });
        expect(made[2].body).toEqual({ chatId, message: TEXT });
      },
    );

    it('sends nothing when neither ID has an account', async () => {
      const fetchFn = greenApi([]);

      const error = await sendError(fetchFn, CM_MOBILE);

      expect(error.reason).toBe('no WhatsApp account');
      expect(error.message).not.toContain('677123456');
      expect(calls(fetchFn).map(({ method }) => method)).toEqual([
        'checkWhatsapp',
        'checkWhatsapp',
      ]);
    });

    it.each([
      // F-112: 622… (a post-2014 mobile) and 222… (the old fixed line 22…)
      // end with the same 8 digits; neither may reach that old ID's owner.
      ['a post-2014 mobile range (62x)', '+237622123456', '23722123456'],
      ['another post-2014 mobile range (64x)', '+237642123456', '23742123456'],
      ['a Nexttel 66x', '+237662123456', '23762123456'],
      ['a fixed line (22x)', '+237222123456', '23722123456'],
      ['a number of another first digit (9)', '+237912345678', '23712345678'],
    ])(
      'checks %s under its new ID only, even when its last 8 digits have an account',
      async (_label, phone, oldId) => {
        const fetchFn = greenApi([oldId]);

        const error = await sendError(fetchFn, phone);

        expect(error.reason).toBe('no WhatsApp account');
        expect(calls(fetchFn).map(({ body }) => body)).toEqual([
          { phoneNumber: Number(phone.slice(1)) },
        ]);
      },
    );

    it('never checks an 8-digit Cameroonian number', async () => {
      const fetchFn = greenApi([]);

      await sendGreenApiMessage(CREDENTIALS, '+23777123456', TEXT, fetchFn);

      expect(calls(fetchFn).map(({ method }) => method)).toEqual([
        'sendMessage',
      ]);
    });
  });

  it('never checks a Malian number, nor an 8-digit Ivorian one', async () => {
    for (const phone of [PHONE, '+22501020304']) {
      const fetchFn = greenApi([]);

      await sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn);

      expect(calls(fetchFn).map(({ method }) => method)).toEqual([
        'sendMessage',
      ]);
    }
  });

  it.each([
    ['an HTTP error', () => json(466, { message: 'limit' }), 'check HTTP 466'],
    [
      'an answer that is not JSON',
      () => Promise.resolve(new Response('oops', { status: 200 })),
      'check bad response',
    ],
    [
      'an answer without the boolean',
      () => json(200, {}),
      'check bad response',
    ],
    [
      'a timeout',
      () => Promise.reject(new DOMException('aborted', 'TimeoutError')),
      'check timeout',
    ],
    [
      'a network error',
      () => Promise.reject(new TypeError(`fetch failed ${CREDENTIALS.token}`)),
      'check network',
    ],
  ])(
    'fails on a check with %s, sending nothing',
    async (_label, respond, reason) => {
      const fetchFn = fakeFetch(respond);

      const error = await sendError(fetchFn);

      expect(error.reason).toBe(reason);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );

  it('shares one 10-second deadline and refuses redirects on every call', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchFn = greenApi(['22507020304']);

    await sendGreenApiMessage(CREDENTIALS, CI_PHONE, TEXT, fetchFn);

    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(GREEN_API_TIMEOUT_MS);
    for (const { init } of calls(fetchFn)) {
      expect(init.signal).toBe(timeout.mock.results[0].value);
      expect(init.redirect).toBe('error');
    }
    timeout.mockRestore();
  });
});

describe('sendGreenApiMessage: Ivorian prefix must match the old operator (F-100)', () => {
  function greenApi() {
    return fakeFetch(() =>
      Promise.reject(new Error('unused')),
    ).mockImplementation((url: string) =>
      url.includes('/checkWhatsapp/')
        ? json(200, { existsWhatsapp: false })
        : json(200, { idMessage: 'id' }),
    );
  }

  it.each([
    ['Moov 01 for an old 02', '+2250102030405', 22502030405],
    ['MTN 05 for an old 54', '+2250554000000', 22554000000],
    ['Orange 07 for an old 77', '+2250777000000', 22577000000],
  ])(
    'checks the old ID when the prefix is right (%s)',
    async (_label, phone, old) => {
      const fetchFn = greenApi();

      await expect(
        sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn),
      ).rejects.toThrow(WhatsappSendError);

      const checked = (fetchFn.mock.calls as [string, RequestInit][]).map(
        ([, init]) =>
          (JSON.parse(init.body as string) as { phoneNumber: number })
            .phoneNumber,
      );
      expect(checked).toEqual([Number(phone.slice(1)), old]);
    },
  );

  it.each([
    ['Moov 01 with an Orange old number', '+2250107020304'],
    ['MTN 05 with a Moov old number', '+2250501020304'],
    ['Orange 07 with an MTN old number', '+2250754000000'],
    ['a fixed-line prefix', '+2252721000000'],
  ])(
    'never falls back on a mismatched prefix (%s): one check, then no account',
    async (_label, phone) => {
      const fetchFn = greenApi();

      const error = await sendGreenApiMessage(CREDENTIALS, phone, TEXT, fetchFn)
        .then(() => undefined)
        .catch((rejected: unknown) => rejected);

      expect(error).toBeInstanceOf(WhatsappSendError);
      expect((error as WhatsappSendError).reason).toBe('no WhatsApp account');
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );
});

describe('sendGreenApiMessage with a copy button', () => {
  const COPY = { copyCode: '123456' };
  /** Answers each call in turn; records the method and the body. */
  function sequence(...answers: (() => Promise<Response>)[]) {
    let next = 0;
    const fetchFn = fakeFetch(() => answers[next++]());
    const made = () =>
      (fetchFn.mock.calls as [string, RequestInit][]).map(([url, init]) => ({
        method: url.split('/').at(-2),
        body: JSON.parse(init.body as string) as unknown,
      }));
    return { fetchFn, made };
  }

  it('sends the text with a "Copier le code" button', async () => {
    const { fetchFn, made } = sequence(() => json(200, { idMessage: 'id' }));

    await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn, COPY);

    const [url] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `https://7103.api.greenapi.com/waInstance7103123456/sendInteractiveButtons/${CREDENTIALS.token}`,
    );
    expect(COPY_BUTTON_TEXT.length).toBeLessThanOrEqual(25);
    expect(made()).toEqual([
      {
        method: 'sendInteractiveButtons',
        body: {
          chatId: '22376000000@c.us',
          body: TEXT,
          buttons: [
            {
              type: 'copy',
              buttonId: '1',
              buttonText: 'Copier le code',
              copyCode: '123456',
            },
          ],
        },
      },
    ]);
  });

  it('sends a plain message, as before, without a code to copy', async () => {
    const { fetchFn, made } = sequence(() => json(200, { idMessage: 'id' }));

    await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn, {});

    expect(made()).toEqual([
      {
        method: 'sendMessage',
        body: { chatId: '22376000000@c.us', message: TEXT },
      },
    ]);
  });

  it.each([400, 466, 500])(
    'falls back to the plain text when Green API refuses the button (HTTP %s)',
    async (status) => {
      const { fetchFn, made } = sequence(
        () => json(status, { message: 'refused' }),
        () => json(200, { idMessage: 'id' }),
      );

      await sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn, COPY);

      expect(made().map(({ method }) => method)).toEqual([
        'sendInteractiveButtons',
        'sendMessage',
      ]);
      expect(made()[1].body).toEqual({
        chatId: '22376000000@c.us',
        message: TEXT,
      });
    },
  );

  it('fails when the plain fallback is refused too', async () => {
    const { fetchFn } = sequence(
      () => json(400, {}),
      () => json(466, {}),
    );

    await expect(
      sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn, COPY),
    ).rejects.toMatchObject({ reason: 'HTTP 466' });
  });

  it.each([
    [
      'a timeout',
      () =>
        Promise.reject(
          Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
        ),
      'timeout',
    ],
    [
      'a network error',
      () => Promise.reject(new TypeError('fetch failed')),
      'network',
    ],
    [
      'an unreadable answer',
      () => Promise.resolve(new Response('not json', { status: 200 })),
      'bad response',
    ],
    ['an answer without idMessage', () => json(200, {}), 'bad response'],
  ])(
    'never sends twice after %s on the button message',
    async (_, answer, reason) => {
      const { fetchFn } = sequence(answer, () =>
        json(200, { idMessage: 'id' }),
      );

      await expect(
        sendGreenApiMessage(CREDENTIALS, PHONE, TEXT, fetchFn, COPY),
      ).rejects.toMatchObject({ reason });
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );

  it('still checks a numbering-switch number first, then sends the button', async () => {
    const { fetchFn, made } = sequence(
      () => json(200, { existsWhatsapp: true }),
      () => json(200, { idMessage: 'id' }),
    );

    await sendGreenApiMessage(
      CREDENTIALS,
      '+2250707020304',
      TEXT,
      fetchFn,
      COPY,
    );

    expect(made().map(({ method }) => method)).toEqual([
      'checkWhatsapp',
      'sendInteractiveButtons',
    ]);
    expect(made()[1].body).toMatchObject({ chatId: '2250707020304@c.us' });
  });
});
