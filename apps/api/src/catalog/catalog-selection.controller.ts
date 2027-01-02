import {
  applyDecorators,
  Controller,
  Get,
  Header,
  Inject,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { StaffRequest } from '../identity/request.js';
import { CatalogProductService } from './catalog.product.service.js';

function publicSelectionRead(responseSchema: string) {
  return applyDecorators(
    Header('Cache-Control', 'no-store'),
    ApiResponse({
      status: 200,
      schema: { $ref: '#/components/schemas/' + responseSchema },
    }),
    ...[400, 404, 500, 503].map((status) =>
      ApiResponse({
        status,
        schema: { $ref: '#/components/schemas/CatalogError' },
      }),
    ),
  );
}

function categoryScope(required: boolean) {
  return applyDecorators(
    ApiQuery({
      name: 'categorySlug',
      required,
      schema: {
        type: 'string',
        minLength: 1,
        maxLength: 120,
        pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
      },
    }),
    ApiQuery({
      name: 'scope',
      required: false,
      schema: {
        type: 'string',
        enum: ['exact', 'subtree'],
        default: 'subtree',
      },
    }),
  );
}

function selectionConditions() {
  return applyDecorators(
    categoryScope(false),
    ApiQuery({
      name: 'q',
      required: false,
      schema: { type: 'string', maxLength: 128 },
    }),
    ApiQuery({
      name: 'brandSlug',
      required: false,
      schema: {
        type: 'string',
        minLength: 1,
        maxLength: 120,
        pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
      },
    }),
    ApiQuery({
      name: 'filter',
      required: false,
      style: 'form',
      explode: true,
      schema: {
        type: 'array',
        minItems: 1,
        maxItems: 40,
        uniqueItems: true,
        items: { type: 'string', minLength: 3, maxLength: 240 },
      },
    }),
  );
}

@ApiTags('catalog-public')
@Controller('v1/public/catalog/selection')
export class CatalogSelectionController {
  constructor(
    @Inject(CatalogProductService)
    private readonly products: CatalogProductService,
  ) {}

  @Get('products')
  @ApiOperation({
    operationId: 'searchPublicCatalogSelectionProducts',
    security: [],
  })
  @publicSelectionRead('PublicCatalogProductListResponse')
  @selectionConditions()
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 10000, default: 1 },
  })
  @ApiQuery({
    name: 'pageSize',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 24 },
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    schema: {
      type: 'string',
      enum: ['name_asc', 'name_desc', 'brand_asc', 'part_number_asc'],
      default: 'name_asc',
    },
  })
  search(@Req() request: StaffRequest, @Query() query: unknown) {
    return this.products.searchSelectionProducts(request, query);
  }

  @Get('facets')
  @ApiOperation({
    operationId: 'countPublicCatalogSelectionFacets',
    security: [],
  })
  @publicSelectionRead('CatalogSelectionFacetsResponse')
  @selectionConditions()
  @ApiQuery({
    name: 'facet',
    required: false,
    style: 'form',
    explode: true,
    schema: {
      type: 'array',
      minItems: 1,
      maxItems: 24,
      uniqueItems: true,
      items: {
        type: 'string',
        minLength: 2,
        maxLength: 80,
        pattern: '^[a-z][a-z0-9_]{1,79}$',
      },
    },
  })
  count(@Req() request: StaffRequest, @Query() query: unknown) {
    return this.products.countSelectionFacets(request, query);
  }

  @Get('attributes')
  @ApiOperation({
    operationId: 'listPublicCatalogSelectionAttributes',
    security: [],
  })
  @publicSelectionRead('PublicCatalogCategoryFilterListResponse')
  @categoryScope(true)
  @ApiQuery({
    name: 'cursor',
    required: false,
    schema: {
      type: 'string',
      minLength: 1,
      maxLength: 256,
      pattern: '^[A-Za-z0-9_-]+$',
    },
  })
  @ApiQuery({
    name: 'pageSize',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 10, default: 10 },
  })
  attributes(@Req() request: StaffRequest, @Query() query: unknown) {
    return this.products.listSelectionAttributes(request, query);
  }
}
