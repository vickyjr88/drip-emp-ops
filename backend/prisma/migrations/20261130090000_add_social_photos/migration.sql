-- Social posts can carry several of a product's photos.
ALTER TABLE "SocialSetting" ADD COLUMN "photosPerPost" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "SocialPost" ADD COLUMN "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SocialPost" ADD COLUMN "photoCount" INTEGER;
