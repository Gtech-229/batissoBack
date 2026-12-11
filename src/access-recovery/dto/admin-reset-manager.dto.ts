import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { StatusReasonRule } from '../../stores/dto/status-reason.dto.js';

const PASSWORD_MESSAGE = 'Le mot de passe actuel est requis';

/** A platform admin resets a store manager's access (32). */
export class AdminResetManagerDto {
  @ApiProperty({
    description: 'Mot de passe actuel de l’administrateur, pour confirmer',
    example: '<votre-mot-de-passe>',
  })
  @IsString({ message: PASSWORD_MESSAGE })
  @MinLength(1, { message: PASSWORD_MESSAGE })
  @MaxLength(128, { message: 'Le mot de passe actuel est trop long' })
  currentPassword: string;

  @ApiProperty({
    description:
      'Pourquoi l’accès est réinitialisé et comment l’identité du gérant a été vérifiée (3 à 500 caractères) ; gardé avec la réinitialisation',
    example: 'Téléphone perdu, identité vérifiée par appel',
  })
  @StatusReasonRule()
  reason: string;

  @ApiPropertyOptional({
    description:
      'Efface aussi les questions de sécurité, si le gérant a oublié ses réponses. Sans cela, il devra y répondre pour choisir un nouveau code PIN.',
    example: false,
  })
  @IsOptional()
  @IsBoolean({
    message: 'Le champ clearSecurityQuestions doit être vrai ou faux',
  })
  clearSecurityQuestions?: boolean;
}
