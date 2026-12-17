namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    // Existing UniFreight codes used when reading a master and writing its houses.
    internal static class OperationCodes
    {
        public const int OperationsFormId = 29;
        public const int MainCarriageRoutingType = 30;

        public const int HouseBLType = 2;
        public const int MasterBLType = 3;

        public const int ImportDirection = 1;
        public const int ExportDirection = 2;

        public const int OceanTransport = 1;
        public const int AirTransport = 2;
        public const int InlandTransport = 3;

        public const int LclShipment = 2;
        public const int ConsolidationShipment = 5;

        public const int ShipperPartnerType = 1;
        public const int ConsigneePartnerType = 2;

        public static bool IsSupportedDirection(int directionType)
        {
            return directionType == ImportDirection || directionType == ExportDirection;
        }

        public static string GetDirectionName(int directionType)
        {
            return directionType == ImportDirection ? "Import" : "Export";
        }
    }
}
