namespace BillWorkflow.Common.Contracts
{
    public class BillLookupRequirement
    {
        public string StepKey { get; set; }
        public string LookupKey { get; set; }
        public string Role { get; set; }
        public string ResolverKey { get; set; }
        public string DisplayName { get; set; }
        public string SourceParty { get; set; }
        public BillLookupSource Source { get; set; }
        public string SearchValue { get; set; }
        public bool IsRequired { get; set; }
    }
}
