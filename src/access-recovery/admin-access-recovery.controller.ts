import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthenticatedAdmin } from '../admin-auth/authenticated-admin.js';
import { CurrentAdmin } from '../admin-auth/decorators/current-admin.decorator.js';
import { RequirePermission } from '../admin-auth/decorators/require-permission.decorator.js';
import { ErrorResponse } from '../common/errors/error-response.js';
import { invalidUserId } from '../staff/staff.errors.js';
import { invalidStoreId } from '../stores/stores.errors.js';
import { AccessRecoveryService } from './access-recovery.service.js';
import { AdminResetManagerDto } from './dto/admin-reset-manager.dto.js';
import { ManagerAccessResetView } from './dto/manager-access-reset-view.js';

const StoreIdPipe = new ParseUUIDPipe({ exceptionFactory: invalidStoreId });
const UserIdPipe = new ParseUUIDPipe({ exceptionFactory: invalidUserId });

@ApiTags('Administration - Gérants')
@ApiCookieAuth()
@Controller('admin/stores/:id/managers/:userId')
// `:id`, as every admin store route: `:storeId` is kept for the mobile store
// routes, which must all carry StoreRoles (store-access coverage test).
export class AdminAccessRecoveryController {
  constructor(private readonly recovery: AccessRecoveryService) {}

  /**
   * @description A platform admin resets a store manager's access after a lost phone or a forgotten PIN; another manager never can
   * @route POST /api/v1/admin/stores/:id/managers/:userId/access-reset
   * @access Admin with managers.access-reset (password re-confirmed)
   * @param id (UUID) the store
   * @param userId (UUID) the manager
   * @body AdminResetManagerDto (currentPassword, reason, clearSecurityQuestions?)
   * @returns 200 ManagerAccessResetView; 400; 401 INVALID_CREDENTIALS; 403; 404 MANAGER_NOT_FOUND
   */
  @Post('access-reset')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('managers.access-reset')
  @ApiOperation({
    summary: 'Réinitialiser l’accès d’un gérant',
    description:
      'Après une perte de téléphone ou un code PIN oublié, une fois l’identité du gérant vérifiée hors de l’application. Un gérant ne peut pas réinitialiser un autre gérant : seul un administrateur le peut, avec un motif et son mot de passe. Le code PIN est effacé, toutes les sessions sont fermées et aucun appareil n’est plus reconnu, dans toutes les quincailleries ; les questions de sécurité aussi, si demandé. Le gérant se reconnecte avec un code SMS et choisit un nouveau code PIN ; il est prévenu par SMS. La réinitialisation est enregistrée avec l’administrateur et le motif. Aucun argent n’est déplacé.',
  })
  @ApiParam({ name: 'id', description: 'Identifiant de la quincaillerie' })
  @ApiParam({ name: 'userId', description: 'Identifiant du gérant' })
  @ApiOkResponse({
    description: 'Accès réinitialisé',
    type: ManagerAccessResetView,
  })
  @ApiBadRequestResponse({
    description:
      'Identifiant, mot de passe, motif ou option invalide (`details`)',
    type: ErrorResponse,
  })
  @ApiUnauthorizedResponse({
    description:
      'Non connecté ; mot de passe incorrect (`INVALID_CREDENTIALS`, compté dans le blocage)',
    type: ErrorResponse,
  })
  @ApiForbiddenResponse({
    description:
      'Permission manquante ; administrateur bloqué après trop de mots de passe faux',
    type: ErrorResponse,
  })
  @ApiNotFoundResponse({
    description:
      'Pas un gérant actif de cette quincaillerie (`MANAGER_NOT_FOUND`)',
    type: ErrorResponse,
  })
  resetManager(
    @Param('id', StoreIdPipe) storeId: string,
    @Param('userId', UserIdPipe) userId: string,
    @Body() body: AdminResetManagerDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ): Promise<ManagerAccessResetView> {
    return this.recovery.resetManager(admin.adminId, storeId, userId, body);
  }
}
