namespace BillWorkflow.Common.Contracts
{
    public class BillReferenceLookup
    {
        public string LookupKey { get; set; }
        public string Role { get; set; }
        public string SearchValue { get; set; }
        public BillLookupSource Source { get; set; }
    }
}
