import { MaxLength, IsString, MinLength } from "class-validator";

export class EditMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(262144)
  encryptedContent!: string;
}

