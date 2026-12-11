import { ApiProperty } from '@nestjs/swagger';
import { AccessResetView } from './access-reset-view.js';

/** What the admin sees after a manager reset (32): never a phone or a key. */
export class ManagerAccessResetView extends AccessResetView {
  @ApiProperty({
    description: 'Les questions de sécurité ont été effacées',
    example: false,
  })
  securityQuestionsCleared: boolean;
}
