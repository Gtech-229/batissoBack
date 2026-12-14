-- Deleting a category (33): the category is hidden, never erased.
ALTER TYPE "ActivityAction" ADD VALUE 'ARTICLE_CATEGORY_DELETED';

ALTER TABLE "article_categories" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- Names stay unique per store ignoring case, among the categories not deleted:
-- a deleted category's name can be used again (Prisma cannot declare a
-- partial index on an expression).
DROP INDEX "article_categories_storeId_name_key";
CREATE UNIQUE INDEX "article_categories_storeId_name_key" ON "article_categories" ("storeId", lower("name")) WHERE "deletedAt" IS NULL;
