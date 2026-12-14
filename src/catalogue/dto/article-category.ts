import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, Length, Min } from 'class-validator';
import { Trim } from '../../common/validation/trim.js';
import type { ArticleCategory } from '../../generated/prisma/client.js';

const NAME_MESSAGE = 'Le nom de la catégorie doit contenir 1 à 60 caractères';

/** Creating or renaming a category: the same single field. */
export class CategoryNameDto {
  @ApiProperty({ description: 'Nom de la catégorie', example: 'Ciment' })
  @Trim()
  @IsString({ message: NAME_MESSAGE })
  @Length(1, 60, { message: NAME_MESSAGE })
  name: string;
}

export class ArticleCategoryView {
  @ApiProperty({
    description: 'Identifiant de la catégorie',
    example: '0192f0a4-7b1c-7c3e-9d2a-5e6f7a8b9c0d',
  })
  id: string;

  @ApiProperty({ description: 'Nom', example: 'Ciment' })
  name: string;

  @ApiProperty({
    description: 'Date de création',
    example: '2026-10-23T10:00:00.000Z',
  })
  createdAt: Date;
}

const COUNT_MESSAGE =
  'Le nombre d’articles confirmé doit être un nombre entier positif ou nul';

/**
 * Deleting a category (33): the article count the manager saw and confirmed.
 * A count that no longer matches refuses the deletion (CATEGORY_CHANGED).
 */
export class DeleteCategoryDto {
  @ApiProperty({
    description:
      'Nombre d’articles de la catégorie montré au gérant et confirmé par lui (`articleCount` de la catégorie)',
    example: 4,
  })
  @IsInt({ message: COUNT_MESSAGE })
  @Min(0, { message: COUNT_MESSAGE })
  articleCount: number;
}

/** One category with the number of its articles, shown before a deletion. */
export class ArticleCategoryDetailView extends ArticleCategoryView {
  @ApiProperty({
    description:
      'Nombre d’articles de la catégorie, en vente ou non : tous deviendront indisponibles si elle est supprimée',
    example: 4,
  })
  articleCount: number;
}

export class DeletedCategoryView {
  @ApiProperty({
    description: 'Identifiant de la catégorie',
    example: '0192f0a4-7b1c-7c3e-9d2a-5e6f7a8b9c0d',
  })
  id: string;

  @ApiProperty({ description: 'Nom', example: 'Ciment' })
  name: string;

  @ApiProperty({
    description: 'Date de suppression',
    example: '2026-12-14T10:00:00.000Z',
  })
  deletedAt: Date;

  @ApiProperty({
    description:
      'Nombre d’articles qui étaient en vente et sont devenus indisponibles',
    example: 3,
  })
  articlesMadeUnavailable: number;
}

/** Categories are listed by name. */
export const CATEGORIES_ORDER = [{ name: 'asc' }, { id: 'asc' }] as const;

export function toArticleCategoryView(
  category: ArticleCategory,
): ArticleCategoryView {
  return {
    id: category.id,
    name: category.name,
    createdAt: category.createdAt,
  };
}
