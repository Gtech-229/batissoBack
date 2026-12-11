import { ForbiddenException, NotFoundException } from '@nestjs/common';

// `error` is the stable code the mobile app relies on; `message` is shown to users.

/** Managers are reset by admins, never by a manager (themselves included). */
export function managerResetNotAllowed(): ForbiddenException {
  return new ForbiddenException({
    message: 'L’accès d’un gérant ne peut pas être réinitialisé ici',
    error: 'MANAGER_RESET_NOT_ALLOWED',
  });
}

/**
 * Not an active manager of this store (32): a seller, a customer, an inactive
 * manager or an unknown user all answer the same, so the route probes no one.
 */
export function managerNotFound(): NotFoundException {
  return new NotFoundException({
    message: 'Gérant introuvable dans cette quincaillerie',
    error: 'MANAGER_NOT_FOUND',
  });
}
