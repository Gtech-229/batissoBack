import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './utils/app.js';
import { createMali, createStoreRecord } from './utils/countries.js';
import { resetDatabase } from './utils/reset-database.js';
import { signedInStaff, type MobileStaff } from './utils/staff.js';

// Deleting a category (33): the category is hidden, never erased, and its
// articles leave the catalogue for good while staying readable for the
// orders and goals that name them.
describe('Category deletion (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storeId: string;
  let manager: MobileStaff;
  let seller: MobileStaff;
  let outsider: MobileStaff;
  let otherStoreId: string;
  let customer: MobileStaff;
  let accountId: string;
  let cementCategoryId: string;
  let paintCategoryId: string;
  let cementId: string;
  let paintId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    await createMali(prisma);
    storeId = (await createStoreRecord(prisma, { status: 'VERIFIED' })).id;
    manager = await signedInStaff(app, prisma, {
      phone: '+22376000000',
      store: { id: storeId, role: 'MANAGER' },
    });
    seller = await signedInStaff(app, prisma, {
      phone: '+22376000001',
      store: { id: storeId, role: 'SELLER' },
    });
    otherStoreId = (await createStoreRecord(prisma, { status: 'VERIFIED' })).id;
    outsider = await signedInStaff(app, prisma, {
      phone: '+22376000002',
      store: { id: otherStoreId, role: 'MANAGER' },
    });
    customer = await signedInStaff(app, prisma, { phone: '+22376445566' });
    accountId = (
      await api()
        .post(`/api/v1/stores/${storeId}/accounts`)
        .set('Authorization', seller.authorization)
        .send({
          customer: {
            phone: customer.phone,
            firstName: 'Fanta',
            lastName: 'Keita',
          },
          termsAccepted: true,
        })
        .expect(201)
    ).body.id as string;
    cementCategoryId = await category('Ciment');
    paintCategoryId = await category('Peinture');
    cementId = await article({
      name: 'Ciment CPA 45',
      categoryId: cementCategoryId,
      unit: 'sac de 50 kg',
      price: '5000',
    });
    paintId = await article({
      name: 'Peinture blanche',
      categoryId: paintCategoryId,
      unit: 'pot de 20 L',
      price: '25000',
    });
  });

  afterAll(async () => {
    await app.close();
  });

  const api = () => request(app.getHttpServer());
  const store = `/api/v1/stores`;
  const categoriesUrl = () => `${store}/${storeId}/article-categories`;
  const articlesUrl = () => `${store}/${storeId}/articles`;
  const category = async (name: string) =>
    (await prisma.articleCategory.create({ data: { storeId, name } })).id;
  const article = async (body: Record<string, unknown>) =>
    (
      await api()
        .post(articlesUrl())
        .set('Authorization', manager.authorization)
        .send(body)
        .expect(201)
    ).body.id as string;
  /** Marks a category deleted directly, as the deletion route will. */
  const markDeleted = (id: string) =>
    prisma.articleCategory.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  const names = (body: { name: string }[]) => body.map((item) => item.name);
  const itemNames = (body: { items: { name: string }[] }) => names(body.items);

  describe('a deleted category is gone', () => {
    beforeEach(async () => {
      await markDeleted(paintCategoryId);
    });

    it('is left out of the staff list', async () => {
      const res = await api()
        .get(categoriesUrl())
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(names(res.body)).toEqual(['Ciment']);
    });

    it('is left out of the customer list', async () => {
      const res = await api()
        .get(`/api/v1/me/accounts/${accountId}/article-categories`)
        .set('Authorization', customer.authorization)
        .expect(200);
      expect(names(res.body)).toEqual(['Ciment']);
    });

    it('cannot be renamed: 404', async () => {
      await api()
        .patch(`${categoriesUrl()}/${paintCategoryId}`)
        .set('Authorization', manager.authorization)
        .send({ name: 'Peintures' })
        .expect(404)
        .expect((r) => expect(r.body.message).toBe('Catégorie introuvable'));
    });

    it('cannot receive a new article: 404', async () => {
      await api()
        .post(articlesUrl())
        .set('Authorization', manager.authorization)
        .send({
          name: 'Peinture bleue',
          categoryId: paintCategoryId,
          unit: 'pot de 20 L',
          price: '26000',
        })
        .expect(404)
        .expect((r) => expect(r.body.message).toBe('Catégorie introuvable'));
      expect(await prisma.article.count({ where: { storeId } })).toBe(2);
    });

    it('cannot receive an article moved to it: 404', async () => {
      await api()
        .patch(`${articlesUrl()}/${cementId}`)
        .set('Authorization', manager.authorization)
        .send({ categoryId: paintCategoryId })
        .expect(404)
        .expect((r) => expect(r.body.message).toBe('Catégorie introuvable'));
      const cement = await prisma.article.findUniqueOrThrow({
        where: { id: cementId },
      });
      expect(cement.categoryId).toBe(cementCategoryId);
    });
  });

  describe('the articles of a deleted category', () => {
    beforeEach(async () => {
      await prisma.article.update({
        where: { id: paintId },
        data: { available: false },
      });
      await markDeleted(paintCategoryId);
    });

    it('are left out of the staff article list, even when asked for', async () => {
      const all = await api()
        .get(articlesUrl())
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(itemNames(all.body)).toEqual(['Ciment CPA 45']);
      expect(all.body.total).toBe(1);

      const byCategory = await api()
        .get(articlesUrl())
        .query({ categoryId: paintCategoryId, available: 'false' })
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(byCategory.body.items).toEqual([]);
      expect(byCategory.body.total).toBe(0);
    });

    it('are left out of the customer catalogue', async () => {
      const res = await api()
        .get(`/api/v1/me/accounts/${accountId}/articles`)
        .set('Authorization', customer.authorization)
        .expect(200);
      expect(itemNames(res.body)).toEqual(['Ciment CPA 45']);
    });

    it('stay readable one by one, with their price history', async () => {
      const res = await api()
        .get(`${articlesUrl()}/${paintId}`)
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(res.body).toMatchObject({
        name: 'Peinture blanche',
        available: false,
        category: { id: paintCategoryId, name: 'Peinture' },
      });

      const prices = await api()
        .get(`${articlesUrl()}/${paintId}/prices`)
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(prices.body.total).toBe(1);
    });

    it('cannot be put back on sale or changed: 409 CATEGORY_DELETED', async () => {
      for (const body of [
        { available: true },
        { name: 'Peinture blanche mate' },
        { categoryId: cementCategoryId },
      ]) {
        await api()
          .patch(`${articlesUrl()}/${paintId}`)
          .set('Authorization', manager.authorization)
          .send(body)
          .expect(409)
          .expect((r) => {
            expect(r.body.error).toBe('CATEGORY_DELETED');
            expect(r.body.message).toBe(
              'La catégorie de cet article a été supprimée',
            );
          });
      }
      const paint = await prisma.article.findUniqueOrThrow({
        where: { id: paintId },
      });
      expect(paint).toMatchObject({
        name: 'Peinture blanche',
        available: false,
        categoryId: paintCategoryId,
      });
    });

    it('cannot have its price changed: 409 CATEGORY_DELETED', async () => {
      await api()
        .post(`${articlesUrl()}/${paintId}/prices`)
        .set('Authorization', manager.authorization)
        .send({ price: '27000' })
        .expect(409)
        .expect((r) => expect(r.body.error).toBe('CATEGORY_DELETED'));
      expect(
        await prisma.priceHistory.count({ where: { articleId: paintId } }),
      ).toBe(1);
    });
  });

  const categoryUrl = (id: string) => `${categoriesUrl()}/${id}`;
  const show = (id: string, as: MobileStaff = seller) =>
    api().get(categoryUrl(id)).set('Authorization', as.authorization);
  const remove = (id: string, body: unknown, as: MobileStaff = manager) =>
    api()
      .delete(categoryUrl(id))
      .set('Authorization', as.authorization)
      .send(body as object);
  const deleteLogs = () =>
    prisma.activityLog.findMany({
      where: { action: 'ARTICLE_CATEGORY_DELETED' },
    });

  describe('GET /stores/:storeId/article-categories/:categoryId', () => {
    it('gives the category with its articles, on sale or not, to a seller', async () => {
      await article({
        name: 'Peinture bleue',
        categoryId: paintCategoryId,
        unit: 'pot de 20 L',
        price: '26000',
        available: false,
      });

      const res = await show(paintCategoryId).expect(200);
      expect(res.body).toEqual({
        id: paintCategoryId,
        name: 'Peinture',
        createdAt: expect.any(String),
        articleCount: 2,
      });
    });

    it('counts 0 for an empty category', async () => {
      const empty = await category('Carrelage');
      const res = await show(empty, manager).expect(200);
      expect(res.body.articleCount).toBe(0);
    });

    it('answers 404 for a deleted category or another store’s', async () => {
      await markDeleted(paintCategoryId);
      await show(paintCategoryId)
        .expect(404)
        .expect((r) => expect(r.body.message).toBe('Catégorie introuvable'));
      const foreign = (
        await prisma.articleCategory.create({
          data: { storeId: otherStoreId, name: 'Fer' },
        })
      ).id;
      await show(foreign).expect(404);
    });

    it('refuses a malformed id with a French 400', async () => {
      await show('c-1')
        .expect(400)
        .expect((r) =>
          expect(r.body.message).toBe('Identifiant de catégorie invalide'),
        );
    });
  });

  describe('DELETE /stores/:storeId/article-categories/:categoryId', () => {
    beforeEach(async () => {
      // A second paint article, already off sale: counted, not "made unavailable".
      await article({
        name: 'Peinture bleue',
        categoryId: paintCategoryId,
        unit: 'pot de 20 L',
        price: '26000',
        available: false,
      });
    });

    it('hides the category, makes its articles unavailable, and logs it', async () => {
      const res = await remove(paintCategoryId, { articleCount: 2 }).expect(
        200,
      );

      expect(res.body).toEqual({
        id: paintCategoryId,
        name: 'Peinture',
        deletedAt: expect.any(String),
        articlesMadeUnavailable: 1,
      });
      const deleted = await prisma.articleCategory.findUniqueOrThrow({
        where: { id: paintCategoryId },
      });
      expect(deleted.deletedAt?.toISOString()).toBe(res.body.deletedAt);
      expect(
        await prisma.article.findMany({
          where: { categoryId: paintCategoryId },
          select: { available: true },
        }),
      ).toEqual([{ available: false }, { available: false }]);
      // The other category's article is untouched.
      expect(
        await prisma.article.findUniqueOrThrow({ where: { id: cementId } }),
      ).toMatchObject({ available: true });
      // Nothing is erased: both articles and their prices are still there.
      expect(
        await prisma.priceHistory.count({
          where: { article: { categoryId: paintCategoryId } },
        }),
      ).toBe(2);
      expect(await deleteLogs()).toEqual([
        expect.objectContaining({
          storeId,
          userId: manager.userId,
          oldValue: { categoryId: paintCategoryId, name: 'Peinture' },
          newValue: {
            deletedAt: res.body.deletedAt,
            articlesMadeUnavailable: 1,
          },
        }),
      ]);

      const list = await api()
        .get(categoriesUrl())
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(names(list.body)).toEqual(['Ciment']);
    });

    it('deletes an empty category', async () => {
      const empty = await category('Carrelage');
      const res = await remove(empty, { articleCount: 0 }).expect(200);
      expect(res.body).toMatchObject({
        name: 'Carrelage',
        articlesMadeUnavailable: 0,
      });
    });

    it('refuses a count that changed with 409 CATEGORY_CHANGED, deleting nothing', async () => {
      await remove(paintCategoryId, { articleCount: 1 })
        .expect(409)
        .expect((r) => {
          expect(r.body.error).toBe('CATEGORY_CHANGED');
          expect(r.body.message).toBe(
            'Cette catégorie contient maintenant 2 articles ; vérifiez et confirmez à nouveau',
          );
        });
      await remove(paintCategoryId, { articleCount: 0 }).expect(409);

      expect(
        await prisma.articleCategory.findUniqueOrThrow({
          where: { id: paintCategoryId },
        }),
      ).toMatchObject({ deletedAt: null });
      expect(
        await prisma.article.findUniqueOrThrow({ where: { id: paintId } }),
      ).toMatchObject({ available: true });
      expect(await deleteLogs()).toEqual([]);
    });

    it('says "1 article" in the singular', async () => {
      await remove(cementCategoryId, { articleCount: 0 })
        .expect(409)
        .expect((r) =>
          expect(r.body.message).toBe(
            'Cette catégorie contient maintenant 1 article ; vérifiez et confirmez à nouveau',
          ),
        );
    });

    it('lets a new category take the deleted one’s name', async () => {
      await remove(paintCategoryId, { articleCount: 2 }).expect(200);
      await api()
        .post(categoriesUrl())
        .set('Authorization', manager.authorization)
        .send({ name: 'peinture' })
        .expect(201)
        .expect((r) => expect(r.body.name).toBe('peinture'));
    });

    it('keeps existing orders and goals, and refuses new ones on its articles', async () => {
      await api()
        .post(`/api/v1/stores/${storeId}/accounts/${accountId}/deposits`)
        .set('Authorization', seller.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ amount: '100000' })
        .expect(201);
      const goalsUrl = `/api/v1/me/accounts/${accountId}/goals`;
      const goal = await api()
        .post(goalsUrl)
        .set('Authorization', customer.authorization)
        .send({ label: 'Peinture', targetAmount: '150000', articleId: paintId })
        .expect(201);
      const ordersUrl = `/api/v1/stores/${storeId}/accounts/${accountId}/orders`;
      const order = await api()
        .post(ordersUrl)
        .set('Authorization', seller.authorization)
        .send({ lines: [{ articleId: paintId, quantity: 1 }] })
        .expect(201);

      await remove(paintCategoryId, { articleCount: 2 }).expect(200);

      // New orders and goals refuse its articles.
      await api()
        .post(ordersUrl)
        .set('Authorization', seller.authorization)
        .send({ lines: [{ articleId: paintId, quantity: 1 }] })
        .expect(409)
        .expect((r) => expect(r.body.error).toBe('ARTICLE_UNAVAILABLE'));
      await api()
        .post(goalsUrl)
        .set('Authorization', customer.authorization)
        .send({
          label: 'Peinture 2',
          targetAmount: '50000',
          articleId: paintId,
        })
        .expect(409)
        .expect((r) => expect(r.body.error).toBe('ARTICLE_UNAVAILABLE'));

      // The order and the goal made before still name the article.
      const shown = await api()
        .get(`/api/v1/stores/${storeId}/orders/${order.body.id}`)
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(shown.body.lines).toEqual([
        expect.objectContaining({
          articleId: paintId,
          articleName: 'Peinture blanche',
        }),
      ]);
      const detail = await api()
        .get(`/api/v1/stores/${storeId}/accounts/${accountId}`)
        .set('Authorization', seller.authorization)
        .expect(200);
      expect(
        (detail.body.goals as { id: string }[]).find(
          (g) => g.id === goal.body.id,
        ),
      ).toMatchObject({
        equivalence: {
          article: { id: paintId, name: 'Peinture blanche', available: false },
        },
      });
    });

    it('switches off an article put back on sale while the deletion waits (F-125)', async () => {
      const blue = await prisma.article.findFirstOrThrow({
        where: { name: 'Peinture bleue' },
      });
      // A change holding the off-sale article, as PATCH does, about to put it
      // back on sale.
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const changing = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "articles" WHERE "id" = ${blue.id}::uuid FOR UPDATE`;
          await released;
          await tx.article.update({
            where: { id: blue.id },
            data: { available: true },
          });
        },
        { timeout: 20_000 },
      );
      const deleting = remove(paintCategoryId, { articleCount: 2 }).then(
        (response) => response,
      );

      // Release only once the deletion really waits on the article's lock.
      try {
        for (let i = 0; ; i++) {
          const [{ waiting }] = await prisma.$queryRaw<{ waiting: bigint }[]>`
            SELECT COUNT(*) AS "waiting" FROM pg_stat_activity
            WHERE "wait_event_type" = 'Lock' AND "datname" = current_database()`;
          if (waiting > 0n) {
            break;
          }
          if (i > 200) {
            throw new Error('The deletion never waited on the article row');
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      } finally {
        // Released even when the wait fails, so the held transaction ends
        // here and no rejection goes unobserved.
        release();
        await Promise.allSettled([changing, deleting]);
      }
      await changing;

      const response = await deleting;
      expect(response.status).toBe(200);
      expect(response.body.articlesMadeUnavailable).toBe(2);
      expect(
        await prisma.article.findMany({
          where: { categoryId: paintCategoryId },
          select: { available: true },
        }),
      ).toEqual([{ available: false }, { available: false }]);
    });

    it('lets an edit resend the article’s own category while a deletion holds it (F-126)', async () => {
      // A deletion holding the category, as deleteCategory does before it
      // locks the articles.
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const holding = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "article_categories"
            WHERE "id" = ${paintCategoryId}::uuid FOR UPDATE`;
          locked();
          await released;
        },
        { timeout: 20_000 },
      );
      try {
        await isLocked;
        // Before F-126 the edit waited here for the category, while the
        // deletion would wait for the article: a deadlock, then a 500.
        const editing = api()
          .patch(`${articlesUrl()}/${paintId}`)
          .set('Authorization', manager.authorization)
          .send({ categoryId: paintCategoryId, name: 'Peinture blanche mate' })
          .then((response) => response);
        const outcome = await Promise.race([
          editing,
          new Promise<'waited'>((resolve) =>
            setTimeout(() => resolve('waited'), 5_000),
          ),
        ]);
        expect(outcome).not.toBe('waited');
        expect(outcome).toMatchObject({ status: 200 });
      } finally {
        release();
        await Promise.allSettled([holding]);
      }
      await holding;
      expect(
        await prisma.article.findUniqueOrThrow({ where: { id: paintId } }),
      ).toMatchObject({
        name: 'Peinture blanche mate',
        categoryId: paintCategoryId,
      });
    });

    it('answers 404 to a second deletion', async () => {
      await remove(paintCategoryId, { articleCount: 2 }).expect(200);
      await remove(paintCategoryId, { articleCount: 2 })
        .expect(404)
        .expect((r) => expect(r.body.message).toBe('Catégorie introuvable'));
      expect(await deleteLogs()).toHaveLength(1);
    });

    it('refuses a seller with 403 STORE_ROLE_REQUIRED', async () => {
      await remove(paintCategoryId, { articleCount: 2 }, seller)
        .expect(403)
        .expect((r) => expect(r.body.error).toBe('STORE_ROLE_REQUIRED'));
    });

    it('refuses a closed store with 409 STORE_CLOSED', async () => {
      await prisma.hardwareStore.update({
        where: { id: storeId },
        data: { status: 'CLOSED' },
      });
      await remove(paintCategoryId, { articleCount: 2 })
        .expect(409)
        .expect((r) => expect(r.body.error).toBe('STORE_CLOSED'));
      expect(await deleteLogs()).toEqual([]);
    });

    it('answers 404 for another store’s category', async () => {
      const foreign = (
        await prisma.articleCategory.create({
          data: { storeId: otherStoreId, name: 'Fer' },
        })
      ).id;
      await remove(foreign, { articleCount: 0 }).expect(404);
      // Nor can another store's manager delete one of ours.
      await remove(paintCategoryId, { articleCount: 2 }, outsider).expect(404);
      expect(
        await prisma.articleCategory.findUniqueOrThrow({
          where: { id: foreign },
        }),
      ).toMatchObject({ deletedAt: null });
      expect(await deleteLogs()).toEqual([]);
    });

    it('refuses a malformed id or count with a French 400', async () => {
      await remove('c-1', { articleCount: 2 })
        .expect(400)
        .expect((r) =>
          expect(r.body.message).toBe('Identifiant de catégorie invalide'),
        );
      for (const body of [
        {},
        { articleCount: -1 },
        { articleCount: 1.5 },
        { articleCount: '2' },
        { articleCount: 2, confirm: true },
      ]) {
        await remove(paintCategoryId, body).expect(400);
      }
      expect(await deleteLogs()).toEqual([]);
    });
  });
});
