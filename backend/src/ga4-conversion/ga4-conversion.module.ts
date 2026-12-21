import { Module } from '@nestjs/common';
import { Ga4ConversionService } from './ga4-conversion.service';

@Module({
  providers: [Ga4ConversionService],
  exports: [Ga4ConversionService],
})
export class Ga4ConversionModule {}
