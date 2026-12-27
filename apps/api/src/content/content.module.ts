import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import {
  ContentPermissionGuard,
  ContentPublicController,
  ContentStaffController,
} from './content.controller.js';
import { ContentReads } from './read.service.js';
import { ContentWrites } from './write.service.js';
@Module({
  imports: [IdentityModule],
  controllers: [ContentPublicController, ContentStaffController],
  providers: [ContentReads, ContentWrites, ContentPermissionGuard],
})
export class ContentModule {}
