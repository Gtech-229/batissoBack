import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

// `error` is the stable code the mobile app relies on; `message` is shown to users.

export function categoryNotFound(): NotFoundException {
  return new NotFoundException('Catégorie introuvable');
}

export function invalidCategoryId(): BadRequestException {
  return new BadRequestException('Identifiant de catégorie invalide');
}

export function articleNotFound(): NotFoundException {
  return new NotFoundException('Article introuvable');
}

/**
 * The article's category was deleted (33): the article stays readable for the
 * orders and goals that name it, but nobody can change it or put it back on sale.
 */
export function categoryDeleted(): ConflictException {
  return new ConflictException({
    message: 'La catégorie de cet article a été supprimée',
    error: 'CATEGORY_DELETED',
  });
}

/** Only an article on sale can be chosen for a goal. */
export function articleUnavailable(): ConflictException {
  return new ConflictException({
    message: 'Cet article n’est plus en vente',
    error: 'ARTICLE_UNAVAILABLE',
  });
}

export function invalidArticleId(): BadRequestException {
  return new BadRequestException('Identifiant d’article invalide');
}

/** The store already has an article with this name, ignoring case. */
export function articleExists(): ConflictException {
  return new ConflictException({
    message: 'Cette quincaillerie a déjà un article de ce nom',
    error: 'ARTICLE_EXISTS',
  });
}

/** A price change must change the price: the history records real changes only. */
export function priceUnchanged(
  price: string,
  currencyCode: string,
): ConflictException {
  return new ConflictException({
    message: `Le prix du jour est déjà ${price} ${currencyCode}`,
    error: 'PRICE_UNCHANGED',
  });
}

export function nothingToUpdate(): BadRequestException {
  return new BadRequestException(
    'Indiquez au moins un champ à modifier : nom, catégorie, unité ou disponibilité',
  );
}

/**
 * The category's article count changed since the manager saw it (33): nothing
 * is deleted, and the app shows the new count before asking again.
 */
export function categoryChanged(articleCount: number): ConflictException {
  const articles = `${articleCount} article${articleCount > 1 ? 's' : ''}`;
  return new ConflictException({
    message: `Cette catégorie contient maintenant ${articles} ; vérifiez et confirmez à nouveau`,
    error: 'CATEGORY_CHANGED',
  });
}

/** The store already has a category with this name, ignoring case. */
export function categoryExists(): ConflictException {
  return new ConflictException({
    message: 'Cette quincaillerie a déjà une catégorie de ce nom',
    error: 'CATEGORY_EXISTS',
  });
}
