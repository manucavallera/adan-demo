-- Integración opcional con MiCorreo (Correo Argentino).
ALTER TABLE "Product" ADD COLUMN "weightGrams" INTEGER;
ALTER TABLE "Product" ADD COLUMN "heightCm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "widthCm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "lengthCm" INTEGER;

ALTER TABLE "Order" ADD COLUMN "shippingProvider" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "shippingService" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "shippingAgencyCode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "shippingAgencyName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "trackingNumber" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "correoExternalId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ADD COLUMN "correoImportError" TEXT NOT NULL DEFAULT '';

ALTER TABLE "Settings" ADD COLUMN "correoArgentinoEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Settings" ADD COLUMN "originZip" TEXT NOT NULL DEFAULT '3117';
