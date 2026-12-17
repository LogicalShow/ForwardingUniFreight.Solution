namespace BillWorkflow.Common.Contracts
{
    public class ValidationIssue
    {
        public string Code { get; set; }
        public string FieldPath { get; set; }
        public string Message { get; set; }

        internal static string ResolvedReferencePath(string lookupKey = null)
        {
            const string field = nameof(BillReviewDetails.ResolvedReferences);
            return lookupKey == null ? field : field + "." + lookupKey;
        }
    }
}
